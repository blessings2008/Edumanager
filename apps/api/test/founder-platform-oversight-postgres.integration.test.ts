import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_FOUNDER_OVERSIGHT_TEST_DATABASE_URL;
const skipReason = databaseUrl
  ? false
  : "Set EDUMANAGER_FOUNDER_OVERSIGHT_TEST_DATABASE_URL to a disposable PostgreSQL database.";

const migration = await readFile(
  new URL("../../../supabase/migrations/20261221090000_founder_platform_oversight_rpcs.sql", import.meta.url),
  "utf8",
);

function runPsql(sql: string): string {
  assert.ok(databaseUrl, "A disposable PostgreSQL database URL is required.");
  const result = spawnSync("psql", [
    "--no-psqlrc", "--quiet", "--tuples-only", "--no-align",
    "--set", "ON_ERROR_STOP=1", "--file", "-", "--dbname", databaseUrl,
  ], { input: sql, encoding: "utf8", maxBuffer: 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `psql failed: ${result.stderr}`);
  return result.stdout.trim();
}

test("Founder oversight counts only entitled subscription periods and searches audit entity IDs", {
  skip: skipReason,
  timeout: 30_000,
}, () => {
  runPsql(`
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN EXECUTE 'CREATE ROLE anon NOLOGIN'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN EXECUTE 'CREATE ROLE authenticated NOLOGIN'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN EXECUTE 'CREATE ROLE service_role NOLOGIN'; END IF;
END
$roles$;
DROP SCHEMA IF EXISTS private CASCADE;
DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public AUTHORIZATION CURRENT_USER;
CREATE SCHEMA private AUTHORIZATION CURRENT_USER;
GRANT ALL ON SCHEMA public, private TO CURRENT_USER;
GRANT USAGE ON SCHEMA public, private TO service_role;
CREATE TABLE public.schools(id uuid PRIMARY KEY, name text NOT NULL, status text NOT NULL);
CREATE TABLE public.users(
  id uuid PRIMARY KEY, auth_user_id uuid NOT NULL, status text NOT NULL,
  full_name text, email text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.school_memberships(
  school_id uuid NOT NULL, user_id uuid NOT NULL, status text NOT NULL, role text NOT NULL
);
CREATE TABLE public.students(id uuid PRIMARY KEY);
CREATE TABLE public.audit_events(
  id uuid PRIMARY KEY, school_id uuid, actor_user_id uuid, action text NOT NULL,
  entity_type text NOT NULL, entity_id uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.platform_founders(
  app_user_id uuid NOT NULL, auth_user_id uuid NOT NULL, status text NOT NULL
);
CREATE TABLE private.school_subscriptions(
  id uuid PRIMARY KEY, school_id uuid NOT NULL, status text NOT NULL,
  starts_at timestamptz NOT NULL, current_period_start timestamptz,
  current_period_end timestamptz
);
CREATE FUNCTION private.assert_platform_founder(p_actor_auth_user_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $assert$
DECLARE founder_app_user_id uuid;
BEGIN
  SELECT app_user_id INTO founder_app_user_id
  FROM private.platform_founders
  WHERE auth_user_id=p_actor_auth_user_id AND status='active';
  IF founder_app_user_id IS NULL THEN RAISE EXCEPTION 'Founder access required'; END IF;
  RETURN founder_app_user_id;
END
$assert$;
INSERT INTO public.users(id,auth_user_id,status,full_name,email)
VALUES ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','active','Founder','founder@example.invalid');
INSERT INTO private.platform_founders(app_user_id,auth_user_id,status)
VALUES ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','active');
INSERT INTO public.schools(id,name,status) VALUES
 ('10000000-0000-4000-8000-000000000001','Current active','active'),
 ('10000000-0000-4000-8000-000000000002','Future active','active'),
 ('10000000-0000-4000-8000-000000000003','Expired active','active'),
 ('10000000-0000-4000-8000-000000000004','Current trial','active');
INSERT INTO private.school_subscriptions(id,school_id,status,starts_at,current_period_start,current_period_end) VALUES
 ('40000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','active',now()-interval '1 day',now()-interval '1 day',now()+interval '30 days'),
 ('40000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','active',now()+interval '1 day',now()+interval '1 day',now()+interval '30 days'),
 ('40000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000003','active',now()-interval '40 days',now()-interval '40 days',now()-interval '1 day'),
 ('40000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000004','trialing',now()-interval '1 day',now()-interval '1 day',now()+interval '10 days');
INSERT INTO public.audit_events(id,action,entity_type,entity_id)
VALUES ('50000000-0000-4000-8000-000000000001','student.updated','student','60000000-0000-4000-8000-000000000099');
`);
  runPsql(migration);

  const permissions = runPsql(`
SELECT
  has_function_privilege('anon','public.platform_admin_control_centre_overview(uuid)','EXECUTE')::text || ':' ||
  has_function_privilege('authenticated','public.platform_admin_control_centre_overview(uuid)','EXECUTE')::text || ':' ||
  has_function_privilege('service_role','public.platform_admin_control_centre_overview(uuid)','EXECUTE')::text || ':' ||
  has_function_privilege('anon','public.platform_admin_list_users(uuid,text,integer,integer)','EXECUTE')::text || ':' ||
  has_function_privilege('authenticated','public.platform_admin_list_audit_events(uuid,text,uuid,integer,integer)','EXECUTE')::text;
`);
  assert.equal(permissions, "false:false:true:false:false");

  const deniedFounder = runPsql(`
SET ROLE service_role;
DO $security$
BEGIN
  BEGIN
    PERFORM public.platform_admin_control_centre_overview('20000000-0000-4000-8000-000000000099');
    RAISE EXCEPTION 'Expected non-Founder access to be rejected';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Founder access required' THEN RAISE; END IF;
  END;
END
$security$;
RESET ROLE;
`);
  assert.equal(deniedFounder, "");

  const result = runPsql(`
SET ROLE service_role;
SELECT (public.platform_admin_control_centre_overview('20000000-0000-4000-8000-000000000001')->>'subscriptionsActive')
  || ':' ||
  (public.platform_admin_control_centre_overview('20000000-0000-4000-8000-000000000001')->>'subscriptionsTrialing')
  || ':' ||
  jsonb_array_length(public.platform_admin_list_audit_events(
    '20000000-0000-4000-8000-000000000001',
    '60000000-0000-4000-8000-000000000099',NULL,50,0
  ))::text;
`);
  assert.equal(result, "2:1:1");
});
