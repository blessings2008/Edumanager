import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_SUBSCRIPTIONS_ACCESS_TEST_DATABASE_URL;
const skipReason = databaseUrl
  ? false
  : "Set EDUMANAGER_SUBSCRIPTIONS_ACCESS_TEST_DATABASE_URL to run platform subscription RPC integration tests.";

const foundation = await readFile(
  new URL("../../../supabase/migrations/20261217072652_platform_subscription_foundation.sql", import.meta.url), "utf8",
);
const accessMigration = await readFile(
  new URL("../../../supabase/migrations/20261217072656_platform_subscription_access_rpcs.sql", import.meta.url), "utf8",
);
const planAdminMigration = await readFile(
  new URL("../../../supabase/migrations/20261217072701_platform_subscription_plan_admin.sql", import.meta.url), "utf8",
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

test("platform subscription RPCs enforce school membership and Founder identity", {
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
GRANT ALL ON SCHEMA public TO PUBLIC;
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid primary key,email_confirmed_at timestamptz);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE
AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
CREATE TABLE public.users(id uuid primary key,auth_user_id uuid,status text);
CREATE TABLE public.schools(id uuid primary key,name text,school_number text,status text,created_at timestamptz default now());
CREATE TABLE public.school_memberships(school_id uuid,user_id uuid,status text,role text);
`);
  runPsql(foundation);
  runPsql(`
CREATE TABLE private.platform_founders(
 auth_user_id uuid primary key references auth.users(id),
 app_user_id uuid not null unique references public.users(id),
 status text not null
);
INSERT INTO auth.users VALUES
 ('20000000-0000-4000-8000-000000000001',now()),
 ('20000000-0000-4000-8000-000000000002',now());
INSERT INTO public.users VALUES
 ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','active'),
 ('30000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','active');
INSERT INTO public.schools(id,name,school_number,status) VALUES
 ('40000000-0000-4000-8000-000000000001','School One','SCH-001','active'),
 ('40000000-0000-4000-8000-000000000002','School Two','SCH-002','active');
INSERT INTO public.school_memberships VALUES
 ('40000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','active','school_owner');
INSERT INTO private.platform_founders VALUES
 ('20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','active');
`);
  runPsql(accessMigration);
  runPsql(planAdminMigration);

  const planId = runPsql(`
INSERT INTO private.platform_subscription_plans(code,display_name,status)
VALUES ('starter','Starter','active') RETURNING id;
`);
  const versionId = runPsql(`
INSERT INTO private.platform_subscription_plan_versions(
 plan_id,version,currency,amount,billing_interval,status,effective_from
) VALUES ('${planId}',1,'MWK',5000,'monthly','active',now()) RETURNING id;
`);
  runPsql(`
INSERT INTO private.school_subscriptions(
 school_id,plan_version_id,status,starts_at,current_period_start,current_period_end
) VALUES (
 '40000000-0000-4000-8000-000000000001','${versionId}',
 'active',now(),now(),now()+interval '1 month'
);
INSERT INTO private.platform_subscription_invoices(
 school_id,subscription_id,invoice_number,status,currency,subtotal,tax_amount,total,issued_at
)
SELECT school_id,id,'SUB-2026-0001','issued','MWK',5000,0,5000,now()
FROM private.school_subscriptions;
`);

  const ownSchoolRead = runPsql(`
SET ROLE authenticated;
SET request.jwt.claim.sub='20000000-0000-4000-8000-000000000001';
SELECT public.get_my_school_platform_subscription('40000000-0000-4000-8000-000000000001')->'subscription'->>'status';
`);
  assert.equal(ownSchoolRead, "active");

  const crossSchoolRead = runPsql(`
SET ROLE authenticated;
SET request.jwt.claim.sub='20000000-0000-4000-8000-000000000001';
SELECT public.get_my_school_platform_subscription('40000000-0000-4000-8000-000000000002');
`, true);
  assert.match(crossSchoolRead, /Active school membership required/i);

  const adminListFunctionExists = runPsql(`
SELECT to_regprocedure('public.platform_admin_list_subscription_plans(uuid)') IS NOT NULL;
`);
  assert.equal(adminListFunctionExists, "t", "The Founder plan-list RPC must be installed by the access migration.");

  const founderPlanList = runPsql(`
SET ROLE service_role;
SET request.jwt.claims='{"role":"service_role"}';
SELECT jsonb_array_length(public.platform_admin_list_subscription_plans(
 '20000000-0000-4000-8000-000000000001'::uuid
));
`);
  assert.equal(founderPlanList, "1");

  const nonFounderDenied = runPsql(`
SET ROLE service_role;
SET request.jwt.claims='{"role":"service_role"}';
SELECT public.platform_admin_list_subscription_plans(
 '20000000-0000-4000-8000-000000000002'::uuid
);
`, true);
  assert.match(nonFounderDenied, /Founder authorization required/i);

  const draftPlan = runPsql(`
SET ROLE service_role;
SET request.jwt.claims='{"role":"service_role"}';
SELECT public.platform_admin_create_subscription_plan(
 '20000000-0000-4000-8000-000000000001',
 '50000000-0000-4000-8000-000000000001',
 'growth','Growth',null
)->>'status';
`);
  assert.equal(draftPlan, "draft");

  const replayedPlan = runPsql(`
SET ROLE service_role;
SET request.jwt.claims='{"role":"service_role"}';
SELECT public.platform_admin_create_subscription_plan(
 '20000000-0000-4000-8000-000000000001',
 '50000000-0000-4000-8000-000000000001',
 'ignored','Ignored',null
)->>'code';
`);
  assert.equal(replayedPlan, "growth", "Reusing a request ID returns the original result rather than creating a second plan.");

  const draftVersionId = runPsql(`
SET ROLE service_role;
SET request.jwt.claims='{"role":"service_role"}';
SELECT public.platform_admin_create_subscription_plan_version(
 '20000000-0000-4000-8000-000000000001',
 '50000000-0000-4000-8000-000000000002',
 (SELECT id FROM private.platform_subscription_plans WHERE code='growth'),
 'MWK',null,'monthly','{}'::jsonb,'{}'::jsonb
)->>'id';
`);

  const activationFunctionExists = runPsql(`
SELECT to_regprocedure('public.platform_admin_activate_subscription_plan_version(uuid,uuid,uuid,timestamptz)') IS NOT NULL;
`);
  assert.equal(activationFunctionExists, "t", "The plan activation RPC must be installed by the plan administration migration.");

  const unpricedActivation = runPsql(`
SET ROLE service_role;
SET request.jwt.claims='{"role":"service_role"}';
SELECT public.platform_admin_activate_subscription_plan_version(
 '20000000-0000-4000-8000-000000000001'::uuid,
 '50000000-0000-4000-8000-000000000003'::uuid,
 '${draftVersionId}'::uuid,now()::timestamptz
);
`, true);
  assert.match(unpricedActivation, /explicitly configured price/i);

  const pricedVersion = runPsql(`
SET ROLE service_role;
SET request.jwt.claims='{"role":"service_role"}';
SELECT public.platform_admin_create_subscription_plan_version(
 '20000000-0000-4000-8000-000000000001',
 '50000000-0000-4000-8000-000000000004',
 (SELECT id FROM private.platform_subscription_plans WHERE code='growth'),
 'MWK',12500,'annual','{"reports":true}'::jsonb,'{"students":500}'::jsonb
)->>'id';
`);
  const activation = runPsql(`
SET ROLE service_role;
SET request.jwt.claims='{"role":"service_role"}';
SELECT public.platform_admin_activate_subscription_plan_version(
 '20000000-0000-4000-8000-000000000001'::uuid,
 '50000000-0000-4000-8000-000000000005'::uuid,
 '${pricedVersion}'::uuid,timestamptz '2027-01-01 00:00:00+02'
)->>'status';
`);
  assert.equal(activation, "active");

  const versions = runPsql(`
SELECT string_agg(pv.status,',' ORDER BY pv.version)
FROM private.platform_subscription_plan_versions pv
JOIN private.platform_subscription_plans p ON p.id=pv.plan_id
WHERE p.code='growth';
`);
  assert.equal(versions, "draft,active");
});
