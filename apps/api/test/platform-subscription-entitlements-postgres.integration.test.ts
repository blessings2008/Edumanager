import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_SUBSCRIPTION_ENTITLEMENT_TEST_DATABASE_URL;
const skipReason = databaseUrl ? false : "Set EDUMANAGER_SUBSCRIPTION_ENTITLEMENT_TEST_DATABASE_URL for entitlement integration tests.";
const migrationDirectory = new URL("../../../supabase/migrations/", import.meta.url);
const migrationFiles = await readdir(migrationDirectory);
const readMigrationBySuffix = async (suffix: string) => {
  const matches = migrationFiles.filter(name => name.endsWith(suffix));
  assert.equal(matches.length, 1, `Expected exactly one migration ending in ${suffix}; found ${matches.length}.`);
  return readFile(new URL(matches[0], migrationDirectory), "utf8");
};
const manualFinanceMigration = await readMigrationBySuffix("_restore_manual_finance_plan_entitlement.sql");

const migrations = await Promise.all([
  "20261217072652_platform_subscription_foundation.sql",
  "20261217072656_platform_subscription_access_rpcs.sql",
  "20261217072701_platform_subscription_plan_admin.sql",
  "20261217072730_platform_subscription_assignment.sql",
  "20261217072739_platform_subscription_entitlements.sql",
  "20261224193606_subscription_grace_read_only_access.sql",
  readMigrationBySuffix("_restrict_school_entitlement_helper_execute.sql"),
].map(item => typeof item === "string" ? readFile(new URL(`../../../supabase/migrations/${item}`, import.meta.url), "utf8") : item));

function runPsql(sql: string, expectFailure = false): string {
  assert.ok(databaseUrl);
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

test("subscription entitlement evaluator checks membership, rollout switch, dates and plan features", {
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
DROP SCHEMA IF EXISTS auth CASCADE;
CREATE SCHEMA public AUTHORIZATION CURRENT_USER;
CREATE SCHEMA private AUTHORIZATION CURRENT_USER;
CREATE SCHEMA auth AUTHORIZATION CURRENT_USER;
GRANT ALL ON SCHEMA public,private,auth TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO service_role,authenticated;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $auth_jwt$
  SELECT jsonb_build_object('role', current_setting('request.jwt.claim.role', true))
$auth_jwt$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $auth_uid$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$auth_uid$;
CREATE TABLE public.schools (
  id uuid primary key,name text not null,school_number text,status text not null default 'active',
  created_at timestamptz not null default now()
);
CREATE TABLE auth.users(id uuid primary key,email_confirmed_at timestamptz);
CREATE TABLE public.users(id uuid primary key,auth_user_id uuid not null,status text not null);
CREATE TABLE public.school_memberships(
  school_id uuid not null,user_id uuid not null,status text not null,role text not null,
  primary key(school_id,user_id)
);
CREATE TABLE private.platform_founders(app_user_id uuid not null,auth_user_id uuid not null,status text not null);
INSERT INTO public.schools(id,name,school_number,status)
VALUES ('10000000-0000-4000-8000-000000000001','Entitlement Test School','ENT-001','active');
INSERT INTO auth.users(id,email_confirmed_at)
VALUES ('20000000-0000-4000-8000-000000000001',now());
INSERT INTO public.users(id,auth_user_id,status)
VALUES ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','active');
INSERT INTO public.school_memberships(school_id,user_id,status,role)
VALUES ('10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','active','school_owner');
INSERT INTO private.platform_founders(app_user_id,auth_user_id,status)
VALUES ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','active');
`);
  for (const migration of migrations) runPsql(migration);

  runPsql(`
INSERT INTO private.platform_subscription_plans(code,display_name,status)
VALUES ('school-standard','School Standard','active');
INSERT INTO private.platform_subscription_plan_versions(
  plan_id,version,currency,amount,billing_interval,entitlements,limits,status,effective_from
)
SELECT id,1,'MWK',125000,'termly','{"attendance":true,"finance":false}'::jsonb,'{}'::jsonb,'active',now()-interval '1 day'
FROM private.platform_subscription_plans WHERE code='school-standard';
INSERT INTO private.school_subscriptions(
  school_id,plan_version_id,status,starts_at,current_period_start,current_period_end
)
SELECT '10000000-0000-4000-8000-000000000001',id,'active',now()-interval '1 day',
  now()-interval '1 day',now()+interval '89 days'
FROM private.platform_subscription_plan_versions;
SET request.jwt.claim.role='service_role';
SET request.jwt.claim.sub='20000000-0000-4000-8000-000000000001';
SET ROLE service_role;

DO $assert$
DECLARE result jsonb;
BEGIN
  result := public.platform_check_school_entitlement(
    '20000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000001','attendance'
  );
  IF NOT (result @> '{"allowed":true,"reason":"enforcement_disabled"}'::jsonb) THEN
    RAISE EXCEPTION 'Default-off rollout switch must preserve existing school access';
  END IF;

  PERFORM public.platform_admin_set_subscription_enforcement(
    '20000000-0000-4000-8000-000000000001',
    '40000000-0000-4000-8000-000000000001',
    true,
    'Founder-approved entitlement rollout test'
  );

  result := public.platform_check_school_entitlement(
    '20000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000001','attendance'
  );
  IF NOT (result @> '{"allowed":true,"reason":"entitlement_granted"}'::jsonb) THEN
    RAISE EXCEPTION 'Configured entitlement should be granted to an active member';
  END IF;

  IF (SELECT count(*) FROM private.platform_subscription_events
      WHERE action='platform.subscription.enforcement.changed') <> 1 THEN
    RAISE EXCEPTION 'Enforcement change must be audited exactly once';
  END IF;

  result := public.platform_check_school_entitlement(
    '20000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000001','finance'
  );
  IF NOT (result @> '{"allowed":false,"reason":"entitlement_not_in_plan"}'::jsonb) THEN
    RAISE EXCEPTION 'A feature absent from the plan must be denied';
  END IF;

  UPDATE private.school_subscriptions
    SET current_period_start=now()+interval '2 days',
        current_period_end=now()+interval '90 days'
    WHERE school_id='10000000-0000-4000-8000-000000000001';
  result := public.platform_check_school_entitlement(
    '20000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000001','attendance'
  );
  IF NOT (result @> '{"allowed":false,"reason":"subscription_inactive"}'::jsonb) THEN
    RAISE EXCEPTION 'A subscription before its billing period must be denied';
  END IF;
END
$assert$;
`);

  const jwtBoundResult = runPsql(`
SET request.jwt.claim.role='authenticated';
SET request.jwt.claim.sub='20000000-0000-4000-8000-000000000001';
SET ROLE authenticated;
SELECT (public.platform_check_my_school_entitlement(
  '10000000-0000-4000-8000-000000000001','attendance'
)->>'allowed') || ':' || (public.platform_check_my_school_entitlement(
  '10000000-0000-4000-8000-000000000001','attendance'
)->>'reason');
`);
  assert.equal(jwtBoundResult, "false:subscription_inactive");

  const helperPrivileges = runPsql(`
SELECT
  has_function_privilege('authenticated', 'public.platform_check_school_entitlement(uuid,uuid,text)', 'execute')
  || ':' ||
  has_function_privilege('service_role', 'public.platform_check_school_entitlement(uuid,uuid,text)', 'execute');
`);
  assert.equal(helperPrivileges, "false:true", "Only trusted server-side callers may execute the actor-parameterized entitlement helper.");

  const nonMember = runPsql(`
SET request.jwt.claim.role='service_role';
SET request.jwt.claim.sub='20000000-0000-4000-8000-000000000001';
SET ROLE service_role;
SELECT public.platform_check_school_entitlement(
  '20000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000099','attendance'
);
`, true);
  assert.match(nonMember, /active school membership required/i);

  const browserDenied = runPsql(`
SET request.jwt.claim.role='authenticated';
SET ROLE authenticated;
SELECT public.platform_check_school_entitlement(
  '20000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001','attendance'
);
`, true);
  assert.match(browserDenied, /permission denied/i);

  const deleteSettings = runPsql(`
SET ROLE service_role;
DELETE FROM private.platform_subscription_settings;
`, true);
  assert.match(deleteSettings, /cannot be deleted/i);

  // New active plan versions must not lose the manual-fee entitlement when the catalogue is refreshed.
  runPsql(`
INSERT INTO private.platform_subscription_plans(code,display_name,status)
VALUES ('basic','Basic','active'),('standard','Standard','active'),('premium','Premium','active'),('premium_trial','Premium Trial','active');
INSERT INTO private.platform_subscription_plan_versions(
  plan_id,version,currency,amount,billing_interval,entitlements,limits,status,effective_from
)
SELECT id,1,'MWK',100,'termly','{"students":true,"finance_manual":true,"manual_finance":true}'::jsonb,'{}'::jsonb,'active',now()
FROM private.platform_subscription_plans
WHERE code IN ('basic','standard','premium','premium_trial');
`);
  runPsql(manualFinanceMigration);
  const restoredEntitlements = runPsql(`
SELECT
  count(*) FILTER (WHERE v.entitlements->>'finance_manual_recording'='true')::text || ':' ||
  count(*) FILTER (WHERE v.entitlements ? 'finance_manual' OR v.entitlements ? 'manual_finance')::text || ':' ||
  count(*) FILTER (WHERE p.code='basic' AND v.entitlements->>'communications'='true')::text
FROM private.platform_subscription_plan_versions v
JOIN private.platform_subscription_plans p ON p.id=v.plan_id
WHERE p.code IN ('basic','standard','premium','premium_trial') AND v.version=1;
`);
  assert.equal(restoredEntitlements, "4:0:1", "Every active plan tier must include manual fee recording, and Basic must include communications.");
});
