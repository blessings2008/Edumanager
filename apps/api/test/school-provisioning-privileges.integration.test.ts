import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_ONBOARDING_TEST_DATABASE_URL;
const skipReason = databaseUrl
  ? false
  : "Set EDUMANAGER_ONBOARDING_TEST_DATABASE_URL to run school-provisioning privilege integration tests.";

const provisioningMigration = await readFile(
  new URL("../../../supabase/migrations/20261213145621_revoke_unapproved_school_provisioning.sql", import.meta.url),
  "utf8",
);

function runPsql(sql: string, expectFailure = false): string {
  assert.ok(databaseUrl, "A disposable PostgreSQL database URL is required.");
  const result = spawnSync("psql", [
    "--no-psqlrc", "--quiet", "--tuples-only", "--no-align",
    "--set", "ON_ERROR_STOP=1", "--file", "-", "--dbname", databaseUrl,
  ], { input: sql, encoding: "utf8", maxBuffer: 1024 * 1024 });
  if (result.error) throw result.error;
  if (expectFailure) {
    assert.notEqual(result.status, 0, "Expected PostgreSQL to reject the operation.");
    return result.stderr;
  }
  assert.equal(result.status, 0, `psql failed: ${result.stderr}`);
  return result.stdout.trim();
}

test("school provisioning RPCs are unavailable to authenticated users until Founder authorization", {
  skip: skipReason,
}, () => {
  runPsql(`
DO $roles$
BEGIN
  BEGIN
    BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE 'CREATE ROLE anon NOLOGIN'; END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  BEGIN
    BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE 'CREATE ROLE authenticated NOLOGIN'; END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  BEGIN
    BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE 'CREATE ROLE service_role NOLOGIN'; END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
END
$roles$;

DROP SCHEMA IF EXISTS public CASCADE;
DROP SCHEMA IF EXISTS private CASCADE;
CREATE SCHEMA public;
CREATE SCHEMA private;
GRANT USAGE ON SCHEMA public TO PUBLIC;
GRANT USAGE ON SCHEMA private TO authenticated;

CREATE FUNCTION public.complete_school_onboarding_v2(
  text,text,text[],text,text,text,text,text,text,text,date,date,text,text
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$ SELECT '{"created":true}'::jsonb $$;
CREATE FUNCTION private.complete_school_onboarding_v2(
  text,text,text[],text,text,text,text,text,text,text,date,date,text,text
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$ SELECT '{"created":true}'::jsonb $$;
CREATE FUNCTION public.complete_school_onboarding(
  text,text,date,date,text
) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$ SELECT '20000000-0000-4000-8000-000000000001'::uuid $$;
CREATE FUNCTION private.complete_school_onboarding(
  text,text,date,date,text
) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$ SELECT '20000000-0000-4000-8000-000000000001'::uuid $$;
`);

  runPsql(provisioningMigration, false);

  const grants = runPsql(`
SELECT string_agg(
  routine_name || ':' ||
  has_function_privilege('anon', routine_oid, 'EXECUTE')::text || ':' ||
  has_function_privilege('authenticated', routine_oid, 'EXECUTE')::text || ':' ||
  has_function_privilege('service_role', routine_oid, 'EXECUTE')::text,
  '|' ORDER BY routine_name
)
FROM (
  SELECT p.proname AS routine_name, p.oid AS routine_oid
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE (n.nspname,p.proname) IN (
    ('public','complete_school_onboarding_v2'),
    ('private','complete_school_onboarding_v2'),
    ('public','complete_school_onboarding'),
    ('private','complete_school_onboarding')
  )
) routines;
`);
  assert.equal(grants,
    "complete_school_onboarding:false:false:true|complete_school_onboarding:false:false:true|complete_school_onboarding_v2:false:false:true|complete_school_onboarding_v2:false:false:true",
    "All current and legacy school-provisioning routines must be service-role only.");

  const privateSchemaAccess = runPsql(`
SELECT has_schema_privilege('authenticated','private','USAGE')::text || ':' ||
       has_schema_privilege('service_role','private','USAGE')::text;
`);
  assert.equal(privateSchemaAccess, "true:true",
    "Profile setup may retain private-schema usage while the server can invoke approved routines.");

  const deniedPublicV2 = runPsql(`
SET ROLE authenticated;
SELECT public.complete_school_onboarding_v2(
  'Test School','private',ARRAY['primary']::text[],null,null,null,null,null,null,
  '2026',DATE '2026-01-01',DATE '2026-12-31','Standard 1','primary'
);
`, true);
  assert.match(deniedPublicV2, /permission denied/i);

  const deniedPrivateV2 = runPsql(`
SET ROLE authenticated;
SELECT private.complete_school_onboarding_v2(
  'Test School','private',ARRAY['primary']::text[],null,null,null,null,null,null,
  '2026',DATE '2026-01-01',DATE '2026-12-31','Standard 1','primary'
);
`, true);
  assert.match(deniedPrivateV2, /permission denied/i);

  const deniedPublicLegacy = runPsql(`
SET ROLE authenticated;
SELECT public.complete_school_onboarding(
  'Test School','2026',DATE '2026-01-01',DATE '2026-12-31','Standard 1'
);
`, true);
  assert.match(deniedPublicLegacy, /permission denied/i);

  const deniedPrivateLegacy = runPsql(`
SET ROLE authenticated;
SELECT private.complete_school_onboarding(
  'Test School','2026',DATE '2026-01-01',DATE '2026-12-31','Standard 1'
);
`, true);
  assert.match(deniedPrivateLegacy, /permission denied/i);

  assert.equal(runPsql(`
SET ROLE service_role;
SELECT public.complete_school_onboarding_v2(
  'Test School','private',ARRAY['primary']::text[],null,null,null,null,null,null,
  '2026',DATE '2026-01-01',DATE '2026-12-31','Standard 1','primary'
)->>'created';
`), "true");
  assert.equal(runPsql(`
SET ROLE service_role;
SELECT private.complete_school_onboarding(
  'Test School','2026',DATE '2026-01-01',DATE '2026-12-31','Standard 1'
);
`), "20000000-0000-4000-8000-000000000001");
  assert.equal(runPsql(`
SET ROLE service_role;
SELECT public.complete_school_onboarding(
  'Test School','2026',DATE '2026-01-01',DATE '2026-12-31','Standard 1'
);
`), "20000000-0000-4000-8000-000000000001");
});
