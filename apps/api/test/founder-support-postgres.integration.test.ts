import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_FOUNDER_SUPPORT_TEST_DATABASE_URL;
const skipReason = databaseUrl ? false : "Set EDUMANAGER_FOUNDER_SUPPORT_TEST_DATABASE_URL to a disposable PostgreSQL database.";
const migration = await readFile(new URL("../../../supabase/migrations/20261222163311_founder_support_operations_centre.sql", import.meta.url), "utf8");

function runPsql(sql: string): string {
  assert.ok(databaseUrl, "A disposable PostgreSQL database URL is required.");
  const result = spawnSync("psql", ["--no-psqlrc","--quiet","--tuples-only","--no-align","--set","ON_ERROR_STOP=1","--file","-","--dbname",databaseUrl],
    { input: sql, encoding: "utf8", maxBuffer: 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `psql failed: ${result.stderr}`);
  return result.stdout.trim();
}

test("Founder support migration enforces Founder-only access and records ticket lifecycle", {
  skip: skipReason, timeout: 30_000,
}, () => {
  runPsql(`
DO $roles$
BEGIN
  -- Roles are cluster-wide, while CI runs several disposable database tests
  -- concurrently. Another test may create a role after our existence check.
  BEGIN
    BEGIN
    BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE 'CREATE ROLE anon NOLOGIN'; END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  BEGIN
    BEGIN
    BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE 'CREATE ROLE authenticated NOLOGIN'; END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  ALTER ROLE service_role BYPASSRLS;
END
$roles$;
-- Roles are cluster-wide and may already exist from an earlier isolated test database.
-- Enforce the Supabase service-role attribute even when the role was pre-created.
ALTER ROLE service_role BYPASSRLS;
DROP SCHEMA IF EXISTS private CASCADE;
DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public AUTHORIZATION CURRENT_USER;
CREATE SCHEMA private AUTHORIZATION CURRENT_USER;
GRANT ALL ON SCHEMA public, private TO CURRENT_USER;
GRANT USAGE ON SCHEMA public, private TO service_role;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE public.schools(id uuid PRIMARY KEY, name text NOT NULL, status text NOT NULL);
CREATE TABLE public.users(id uuid PRIMARY KEY, auth_user_id uuid NOT NULL, status text NOT NULL, full_name text, email text);
CREATE TABLE public.audit_events(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), school_id uuid, actor_user_id uuid,
  action text NOT NULL, entity_type text NOT NULL, entity_id uuid, metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.audit_events TO service_role;
CREATE FUNCTION public.set_updated_at() RETURNS trigger LANGUAGE plpgsql
AS $trigger$ BEGIN NEW.updated_at=now(); RETURN NEW; END $trigger$;
CREATE FUNCTION private.assert_platform_founder(p_actor_auth_user_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $assert$
DECLARE app_id uuid;
BEGIN
  SELECT app_user_id INTO app_id FROM private.platform_founders
  WHERE auth_user_id=p_actor_auth_user_id AND status='active';
  IF app_id IS NULL THEN RAISE EXCEPTION 'Founder access required'; END IF;
  RETURN app_id;
END
$assert$;
CREATE TABLE private.platform_founders(app_user_id uuid NOT NULL, auth_user_id uuid NOT NULL, status text NOT NULL);
INSERT INTO public.schools(id,name,status) VALUES ('30000000-0000-4000-8000-000000000001','Example School','active');
INSERT INTO public.users(id,auth_user_id,status,full_name,email) VALUES
 ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','active','Founder','founder@example.invalid');
INSERT INTO private.platform_founders VALUES
 ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','active');
`);
  assert.equal(runPsql("SELECT rolbypassrls::text FROM pg_roles WHERE rolname='service_role';"), "true");
  runPsql(migration);

  const permissions = runPsql(`
SELECT
  has_table_privilege('anon','public.platform_support_tickets','SELECT')::text || ':' ||
  has_table_privilege('authenticated','public.platform_support_tickets','SELECT')::text || ':' ||
  has_table_privilege('service_role','public.platform_support_tickets','SELECT')::text || ':' ||
  has_function_privilege('anon','public.platform_admin_list_support_tickets(uuid,text,text,text,integer,integer)','EXECUTE')::text || ':' ||
  has_function_privilege('authenticated','public.platform_admin_create_support_ticket(uuid,uuid,text,text,text,text,text,text)','EXECUTE')::text || ':' ||
  has_function_privilege('service_role','public.platform_admin_create_support_ticket(uuid,uuid,text,text,text,text,text,text)','EXECUTE')::text;
`);
  assert.equal(permissions, "false:false:true:false:false:true");

  runPsql(`
SET ROLE service_role;
DO $deny$
BEGIN
  BEGIN
    PERFORM public.platform_admin_list_support_tickets('20000000-0000-4000-8000-000000000099');
    RAISE EXCEPTION 'Expected non-Founder access to be rejected';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Founder access required' THEN RAISE; END IF;
  END;
END
$deny$;
RESET ROLE;
`);

  const lifecycle = runPsql(`
SET ROLE service_role;
DO $lifecycle$
DECLARE created jsonb; v_ticket_id uuid; note_id uuid; listed jsonb; changed boolean;
BEGIN
  created := public.platform_admin_create_support_ticket(
    '20000000-0000-4000-8000-000000000001',
    '30000000-0000-4000-8000-000000000001',
    'Jane Admin','jane@example.invalid','technical','high',
    'Attendance register is blank','Teachers cannot see students in the attendance register.'
  );
  v_ticket_id := (created->>'id')::uuid;
  listed := public.platform_admin_list_support_tickets(
    '20000000-0000-4000-8000-000000000001', 'Attendance', 'new', 'high', 50, 0
  );
  IF jsonb_array_length(listed) <> 1 OR listed->0->>'ticketNumber' <> created->>'ticketNumber' THEN
    RAISE EXCEPTION 'Created ticket was not returned by the Founder queue';
  END IF;
  note_id := public.platform_admin_add_support_note(
    '20000000-0000-4000-8000-000000000001', v_ticket_id, 'Checked logs; issue reproduced.'
  );
  changed := public.platform_admin_update_support_ticket(
    '20000000-0000-4000-8000-000000000001', v_ticket_id, 'resolved', 'normal',
    'Founder', 'Attendance list now loads after the fix.', 'Retested with school admin.'
  );
  IF NOT changed OR note_id IS NULL THEN RAISE EXCEPTION 'Ticket lifecycle action failed'; END IF;
  IF (SELECT status FROM public.platform_support_tickets WHERE id=v_ticket_id) <> 'resolved' THEN
    RAISE EXCEPTION 'Ticket status was not persisted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.platform_support_notes n WHERE n.id=note_id AND n.ticket_id=v_ticket_id AND n.visibility='internal') THEN
    RAISE EXCEPTION 'Internal note was not persisted: returned_id=%, ticket_id=%, matching_id_count=%, ticket_note_rows=%',
      note_id, v_ticket_id,
      (SELECT count(*) FROM public.platform_support_notes n WHERE n.id=note_id),
      coalesce((SELECT jsonb_agg(jsonb_build_object('id',n.id,'ticket_id',n.ticket_id,'visibility',n.visibility,'body',n.body))
        FROM public.platform_support_notes n WHERE n.ticket_id=v_ticket_id), '[]'::jsonb);
  END IF;
  IF (SELECT count(*) FROM public.audit_events WHERE entity_id=v_ticket_id) <> 3 THEN
    RAISE EXCEPTION 'Expected create, update and note audit events';
  END IF;
END
$lifecycle$;
RESET ROLE;
`);
  assert.equal(lifecycle, "");
});
