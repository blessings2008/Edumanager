import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_MIGRATION_TEST_DATABASE_URL;
const skipReason = databaseUrl ? false : "Set EDUMANAGER_MIGRATION_TEST_DATABASE_URL to run disposable PostgreSQL platform administrator migration tests.";
const foundation = await readFile(new URL("../../../supabase/migrations/20261111174756_initial_school_tenancy_foundation.sql", import.meta.url), "utf8");
const subscriptions = await readFile(new URL("../../../supabase/migrations/20261210070000_subscription_catalogue_and_school_subscriptions.sql", import.meta.url), "utf8");
const platformAdmins = await readFile(new URL("../../../supabase/migrations/20261210080000_platform_administrator_access.sql", import.meta.url), "utf8");

function runPsql(sql: string, expectFailure = false): string {
  assert.ok(databaseUrl);
  const result = spawnSync("psql", [
    "--no-psqlrc", "--quiet", "--tuples-only", "--no-align",
    "--set", "ON_ERROR_STOP=1", "--file", "-", "--dbname", databaseUrl,
  ], { input: sql, encoding: "utf8", maxBuffer: 1024 * 1024 });
  if (result.error) throw result.error;
  if (expectFailure) assert.notEqual(result.status, 0, "Expected PostgreSQL to reject the operation.");
  else assert.equal(result.status, 0, `psql failed: ${result.stderr}`);
  return result.stdout.trim();
}

test("platform administrator migration creates a separate, server-only and auditable global role", {
  skip: skipReason,
  timeout: 20_000,
}, () => {
  if (!databaseUrl) return;
  runPsql(`
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END
$roles$;
DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA IF NOT EXISTS public AUTHORIZATION CURRENT_USER;
GRANT ALL ON SCHEMA public TO PUBLIC;
`);
  runPsql(foundation);
  runPsql(subscriptions);
  runPsql(platformAdmins);

  assert.equal(runPsql("SELECT count(*) FROM public.platform_administrators;"), "0",
    "The migration must not silently appoint a platform administrator.");
  assert.equal(runPsql("SELECT has_table_privilege('anon','public.platform_administrators','SELECT')::text || ':' || has_table_privilege('authenticated','public.platform_administrators','SELECT')::text || ':' || has_table_privilege('service_role','public.platform_administrators','SELECT')::text;"),
    "false:false:true", "Only the trusted server role can inspect global administrator assignments.");
  assert.equal(runPsql("SELECT bool_and(relrowsecurity)::text FROM pg_class WHERE relname IN ('platform_administrators','platform_administrator_events');"),
    "true", "Both global administrator tables must have RLS enabled.");

  runPsql(`
INSERT INTO public.users(id,email,full_name)
VALUES ('b2000000-0000-4000-8000-000000000001','platform-admin-test@example.test','Platform Admin Test');
INSERT INTO public.platform_administrators(user_id,granted_by,reason)
VALUES ('b2000000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000001','Approved global platform administrator grant');
`);
  assert.equal(runPsql("SELECT event_type FROM public.platform_administrator_events;"), "granted",
    "Administrator grants must automatically create an audit event.");
  runPsql(`
UPDATE public.platform_administrators
SET status='revoked', revoked_by='b2000000-0000-4000-8000-000000000001', revoked_at=now()
WHERE user_id='b2000000-0000-4000-8000-000000000001';
`);
  assert.equal(runPsql("SELECT string_agg(event_type, ',' ORDER BY created_at) FROM public.platform_administrator_events;"), "granted,revoked",
    "Administrator revocations must automatically create an audit event.");
  runPsql("UPDATE public.platform_administrator_events SET reason='tampered' WHERE event_type='granted';", true);
});
