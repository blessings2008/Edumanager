import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_SUBSCRIPTION_ASSIGNMENT_TEST_DATABASE_URL;
const skipReason = databaseUrl
  ? false
  : "Set EDUMANAGER_SUBSCRIPTION_ASSIGNMENT_TEST_DATABASE_URL to run platform subscription assignment migration tests.";

const migrations = await Promise.all([
  "20261217072652_platform_subscription_foundation.sql",
  "20261217072656_platform_subscription_access_rpcs.sql",
  "20261217072701_platform_subscription_plan_admin.sql",
  "20261217072730_platform_subscription_assignment.sql",
].map(name => readFile(new URL(`../../../supabase/migrations/${name}`, import.meta.url), "utf8")));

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

test("subscription assignment is Founder-only, idempotent, date-explicit and audited", {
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
GRANT ALL ON SCHEMA public, private, auth TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO service_role;
CREATE TABLE public.schools (
  id uuid primary key, name text not null, school_number text,
  status text not null default 'active', created_at timestamptz not null default now()
);
CREATE TABLE auth.users (id uuid primary key, email_confirmed_at timestamptz);
CREATE TABLE public.users (id uuid primary key, auth_user_id uuid not null, status text not null);
CREATE TABLE private.platform_founders (
  app_user_id uuid not null, auth_user_id uuid not null, status text not null
);
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('role', current_setting('request.jwt.claim.role', true))
$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
INSERT INTO public.schools(id,name,school_number,status)
VALUES ('10000000-0000-4000-8000-000000000001','Example School','SCH-001','active');
INSERT INTO auth.users(id,email_confirmed_at)
VALUES ('20000000-0000-4000-8000-000000000001',now());
INSERT INTO public.users(id,auth_user_id,status)
VALUES ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','active');
INSERT INTO private.platform_founders(app_user_id,auth_user_id,status)
VALUES ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','active');
`);
  for (const migration of migrations) runPsql(migration);

  runPsql(`
INSERT INTO private.platform_subscription_plans(code,display_name,status)
VALUES ('test-plan','Test Plan','active');
INSERT INTO private.platform_subscription_plan_versions(
  plan_id,version,currency,amount,billing_interval,entitlements,limits,status,effective_from
)
SELECT id,1,'MWK',125000,'termly','{"attendance":true}'::jsonb,'{"students":200}'::jsonb,'active',now()-interval '1 day'
FROM private.platform_subscription_plans WHERE code='test-plan';
SET request.jwt.claim.role='service_role';
SET request.jwt.claim.sub='20000000-0000-4000-8000-000000000001';
SET ROLE service_role;
DO $assert$
DECLARE first_result jsonb; replay_result jsonb; created_count integer; event_count integer;
BEGIN
  first_result := public.platform_admin_assign_school_subscription(
    '20000000-0000-4000-8000-000000000001',
    '40000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000001',
    (SELECT id FROM private.platform_subscription_plan_versions LIMIT 1),
    now(),now(),now()+interval '90 days','Founder-approved test assignment'
  );
  replay_result := public.platform_admin_assign_school_subscription(
    '20000000-0000-4000-8000-000000000001',
    '40000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000001',
    (SELECT id FROM private.platform_subscription_plan_versions LIMIT 1),
    now(),now(),now()+interval '90 days','Founder-approved test assignment'
  );
  IF first_result->>'subscriptionId' IS DISTINCT FROM replay_result->>'subscriptionId' THEN
    RAISE EXCEPTION 'Idempotent replay returned a different subscription';
  END IF;
  SELECT count(*) INTO created_count FROM private.school_subscriptions;
  SELECT count(*) INTO event_count FROM private.platform_subscription_events
    WHERE action='platform.subscription.assigned';
  IF created_count <> 1 OR event_count <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one subscription and one assignment event';
  END IF;
END
$assert$;
`);

  const duplicate = runPsql(`
SET request.jwt.claim.role='service_role';
SET request.jwt.claim.sub='20000000-0000-4000-8000-000000000001';
SET ROLE service_role;
SELECT public.platform_admin_assign_school_subscription(
  '20000000-0000-4000-8000-000000000001',
  '40000000-0000-4000-8000-000000000002',
  '10000000-0000-4000-8000-000000000001',
  (SELECT id FROM private.platform_subscription_plan_versions LIMIT 1),
  now(),now(),now()+interval '90 days','Duplicate assignment attempt'
);
`, true);
  assert.match(duplicate, /already has a current subscription/i);

  const deniedBrowserCall = runPsql(`
SET ROLE authenticated;
SET request.jwt.claim.role='authenticated';
SELECT public.platform_admin_assign_school_subscription(
  '20000000-0000-4000-8000-000000000001',
  '40000000-0000-4000-8000-000000000003',
  '10000000-0000-4000-8000-000000000001',
  (SELECT id FROM private.platform_subscription_plan_versions LIMIT 1),
  now(),now(),now()+interval '90 days','Browser role attempt'
);
`, true);
  assert.match(deniedBrowserCall, /permission denied/i);
});
