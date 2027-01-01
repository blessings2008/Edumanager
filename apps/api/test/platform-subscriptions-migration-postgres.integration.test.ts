import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_SUBSCRIPTIONS_SCHEMA_TEST_DATABASE_URL;
const skipReason = databaseUrl
  ? false
  : "Set EDUMANAGER_SUBSCRIPTIONS_SCHEMA_TEST_DATABASE_URL to run platform subscription migration tests.";

const migration = await readFile(
  new URL("../../../supabase/migrations/20261217072652_platform_subscription_foundation.sql", import.meta.url),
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

test("platform subscription schema is private, priced plans are explicit, and school billing is isolated", {
  skip: skipReason,
  timeout: 30_000,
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
DROP SCHEMA IF EXISTS private CASCADE;
DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public AUTHORIZATION CURRENT_USER;
GRANT ALL ON SCHEMA public TO PUBLIC;
CREATE TABLE public.schools (id uuid primary key);
INSERT INTO public.schools(id) VALUES ('10000000-0000-4000-8000-000000000001');
`);
  runPsql(migration);

  const privileges = runPsql(`
SELECT has_schema_privilege('anon','private','USAGE')::text || ':' ||
       has_schema_privilege('authenticated','private','USAGE')::text || ':' ||
       has_schema_privilege('service_role','private','USAGE')::text || ':' ||
       has_table_privilege('authenticated','private.school_subscriptions','SELECT')::text || ':' ||
       has_table_privilege('service_role','private.school_subscriptions','SELECT')::text;
`);
  assert.equal(privileges, "false:false:true:false:true");

  const deniedBrowserRead = runPsql(`
SET ROLE authenticated;
SELECT * FROM private.school_subscriptions;
`, true);
  assert.match(deniedBrowserRead, /permission denied/i);

  const planVersionId = runPsql(`
INSERT INTO private.platform_subscription_plans(code,display_name)
VALUES ('starter','Starter') RETURNING id;
`);
  const missingPriceActivation = runPsql(`
INSERT INTO private.platform_subscription_plan_versions(
  plan_id,version,currency,billing_interval,status,effective_from
) VALUES ('${planVersionId}',1,'MWK','monthly','active',now());
`, true);
  assert.match(missingPriceActivation, /check constraint/i);

  const configuredVersionId = runPsql(`
INSERT INTO private.platform_subscription_plan_versions(
  plan_id,version,currency,amount,billing_interval,entitlements,limits,status,effective_from
) VALUES (
  '${planVersionId}',1,'MWK',10000,'monthly',
  '{"attendance":true}'::jsonb,'{"students":200}'::jsonb,'active',now()
) RETURNING id;
`);

  runPsql(`
INSERT INTO private.school_subscriptions(
  school_id,plan_version_id,status,starts_at,current_period_start,current_period_end
) VALUES (
  '10000000-0000-4000-8000-000000000001','${configuredVersionId}',
  'active',now(),now(),now()+interval '1 month'
);
`);

  const duplicateSubscription = runPsql(`
INSERT INTO private.school_subscriptions(
  school_id,plan_version_id,status,starts_at
) VALUES (
  '10000000-0000-4000-8000-000000000001','${configuredVersionId}','trialing',now()
);
`, true);
  assert.match(duplicateSubscription, /unique constraint/i);

  const invalidInvoice = runPsql(`
INSERT INTO private.platform_subscription_invoices(
  school_id,subscription_id,invoice_number,status,currency,subtotal,tax_amount,total
)
SELECT school_id,id,'SUB-TEST-001','draft','MWK',100,10,115
FROM private.school_subscriptions LIMIT 1;
`, true);
  assert.match(invalidInvoice, /check constraint/i);

  const validInvoice = runPsql(`
INSERT INTO private.platform_subscription_invoices(
  school_id,subscription_id,invoice_number,status,currency,subtotal,tax_amount,total
)
SELECT school_id,id,'SUB-TEST-002','draft','MWK',100,10,110
FROM private.school_subscriptions LIMIT 1;
SELECT count(*) FROM private.platform_subscription_invoices;
`);
  assert.equal(validInvoice, "1");
});
