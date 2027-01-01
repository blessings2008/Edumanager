import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_TRANSFER_PARENT_TEST_DATABASE_URL;
const skipReason = databaseUrl ? false : "Set EDUMANAGER_TRANSFER_PARENT_TEST_DATABASE_URL to run parent-continuity PostgreSQL tests.";
const migration = await readFile(new URL("../../../supabase/migrations/20261220150246_student_transfer_parent_continuity_and_record_reader.sql", import.meta.url), "utf8");

function runPsql(sql: string): string {
  assert.ok(databaseUrl);
  const result = spawnSync("psql", ["--no-psqlrc", "--quiet", "--tuples-only", "--no-align", "--set", "ON_ERROR_STOP=1", "--file", "-", "--dbname", databaseUrl], {
    input: sql, encoding: "utf8", maxBuffer: 1024 * 1024,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `psql failed: ${result.stderr}`);
  return result.stdout.trim();
}

test("transferred source-school parent can activate, restore historical fees/results, and is revoked safely", {
  skip: skipReason,
  timeout: 30_000,
}, () => {
  if (!databaseUrl) return;
  const sql = `
    drop schema if exists public cascade;
    drop schema if exists auth cascade;
    drop schema if exists private cascade;
    create schema public;
    create schema auth;
    create schema private;
    do $roles$ begin create role anon; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; end $roles$;
    do $roles$ begin create role authenticated; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; end $roles$;
    do $roles$ begin create role service_role; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; end $roles$;
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function private.has_school_permission(p_school_id uuid,p_permission text)
      returns boolean language sql stable as $$ select true $$;

    create table public.schools(id uuid primary key,name text not null,status text not null,currency_code text not null default 'MWK',school_number text);
    create table public.users(id uuid primary key,auth_user_id uuid not null unique,status text not null);
    create table public.school_memberships(user_id uuid,school_id uuid,status text,role text);
    create table public.students(
      id uuid primary key,school_id uuid not null,student_id_number text not null,admission_number text not null,
      first_name text not null,other_names text,last_name text,status text not null
    );
    create table public.guardians(id uuid primary key,school_id uuid not null,full_name text);
    create table public.student_guardians(school_id uuid,student_id uuid,guardian_id uuid);
    create table public.parent_access_codes(
      id uuid primary key,school_id uuid,student_id uuid,guardian_id uuid,
      code_hash text,status text,last_used_at timestamptz
    );
    create table public.parent_portal_attempts(
      attempt_key text primary key,attempts integer not null default 0,
      window_started_at timestamptz not null default now(),blocked_until timestamptz,updated_at timestamptz not null default now()
    );
    create table public.parent_portal_sessions(
      id uuid primary key default gen_random_uuid(),access_code_id uuid,school_id uuid,
      student_id uuid,guardian_id uuid,token_hash text,created_at timestamptz not null default now(),
      expires_at timestamptz,last_seen_at timestamptz,revoked_at timestamptz
    );
    create table public.student_invoice_balances(
      school_id uuid,student_id uuid,status text,invoice_total numeric,paid_total numeric,
      outstanding_balance numeric,invoice_number text,issue_date date,due_date date,currency_code text
    );
    create table public.fee_payment_allocations(school_id uuid,payment_id uuid,invoice_id uuid,amount numeric);
    create table public.fee_payments(
      id uuid,school_id uuid,status text,receipt_number text,paid_at timestamptz,
      created_at timestamptz,payment_method text
    );
    create table public.student_invoices(id uuid,school_id uuid,student_id uuid,status text,invoice_number text);
    create table public.school_assessments(
      id uuid,school_id uuid,status text,title text,academic_year_id uuid,subject_id uuid,
      assessment_date date,published_at timestamptz,created_at timestamptz,total_marks numeric
    );
    create table public.school_assessment_scores(
      school_id uuid,assessment_id uuid,student_id uuid,score_status text,marks numeric,remarks text,
      grade_code_snapshot text,grade_snapshot_recorded boolean not null default false
    );
    create table public.academic_years(id uuid,school_id uuid,name text);
    create table public.school_subjects(id uuid,school_id uuid,name text);
    create table public.school_grade_bands(school_id uuid,grade_code text,min_percentage numeric,max_percentage numeric,sort_order integer);
    create table public.school_notices(
      school_id uuid,status text,audience text,title text,body text,category text,pinned boolean,
      published_at timestamptz,created_at timestamptz
    );
    create table public.student_transfer_requests(
      id uuid primary key,student_id uuid,source_school_id uuid,destination_school_id uuid,
      transfer_code text,status text,requested_by uuid,accepted_by uuid,declined_by uuid,
      created_at timestamptz,expires_at timestamptz,accepted_at timestamptz,declined_at timestamptz,
      destination_class_id uuid,destination_academic_year_id uuid,destination_student_id uuid,
      handed_over_at timestamptz,academic_history_snapshot jsonb,guardian_snapshot jsonb
    );
    insert into public.student_transfer_requests(
      id,student_id,source_school_id,destination_school_id,transfer_code,status,
      requested_by,accepted_by,created_at,expires_at,accepted_at,
      destination_student_id,handed_over_at,academic_history_snapshot,guardian_snapshot
    ) values (
      '90000000-0000-4000-8000-000000000001',
      '30000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000002',
      'TR-READ-001','completed',
      '10000000-0000-4000-8000-000000000001',
      '10000000-0000-4000-8000-000000000002',
      now(),now()+interval '14 days',now(),
      '31000000-0000-4000-8000-000000000001',now(),
      '{"assessments":[],"attendance":[],"enrolments":[],"sourceSchool":"Original School"}'::jsonb,
      '[]'::jsonb
    );

    insert into public.schools(id,name,status,currency_code) values
      ('20000000-0000-4000-8000-000000000001','Original School','active','MWK'),
      ('20000000-0000-4000-8000-000000000002','Receiving School','active','MWK');
    insert into public.users values
      ('10000000-0000-4000-8000-000000000001','11000000-0000-4000-8000-000000000001','active'),
      ('10000000-0000-4000-8000-000000000002','11000000-0000-4000-8000-000000000002','active');
    insert into public.school_memberships values
      ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','active','school_owner'),
      ('10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','active','school_admin');
    insert into public.students values
      ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','P/001/001','ADM-001','Amina',null,'Learner','transferred');
    insert into public.students values
      ('31000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002','P/002/001','ADM-002','Bina',null,'Learner','active');
    insert into public.guardians values
      ('40000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Guardian One');
    insert into public.student_guardians values
      ('20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001');
    insert into public.parent_access_codes values
      ('50000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001',repeat('a',64),'active',null);
    insert into public.student_invoice_balances values
      ('20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','issued',100000,25000,75000,'INV-OLD','2026-01-01','2026-02-01','MWK');
    insert into public.academic_years values ('60000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','2026');
    insert into public.school_subjects values ('70000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Mathematics');
    insert into public.school_assessments values
      ('80000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','published','Midterm','60000000-0000-4000-8000-000000000001','70000000-0000-4000-8000-000000000001','2026-05-01',now(),now(),100);
    insert into public.school_assessment_scores(school_id,assessment_id,student_id,score_status,marks,remarks,grade_code_snapshot,grade_snapshot_recorded) values
      ('20000000-0000-4000-8000-000000000001','80000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','scored',82,'Good progress','A',true);
    -- Current grading bands would yield C, but the published historical grade is A.
    insert into public.school_grade_bands values
      ('20000000-0000-4000-8000-000000000001','B',90,100,1),
      ('20000000-0000-4000-8000-000000000001','C',80,89.99,2);
    insert into public.school_notices values
      ('20000000-0000-4000-8000-000000000001','published','parents_guardians','Term notice','Welcome back','general',true,now(),now());

    ${migration}

    do $test$
    declare
      handover jsonb;
      activated boolean;
      verified jsonb;
      restored jsonb;
      session_hash text := repeat('b',64);
      attempt_key text := repeat('c',64);
      attempt_number integer;
    begin
      -- The handover reader is destination-tenant-only, even though the source
      -- school retains its own historic student and finance records.
      perform set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000002',true);
      handover := public.get_student_transfer_handover('TR-READ-001');
      if handover#>>'{destinationStudentIdNumber}' <> 'P/002/001'
        or handover->>'financialRecordsTransferred' <> 'false' then
        raise exception 'Destination handover reader returned incorrect tenant or finance details: %',handover;
      end if;
      perform set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000001',true);
      begin
        perform public.get_student_transfer_handover('TR-READ-001');
        raise exception 'Source-school administrator unexpectedly read destination handover';
      exception when others then
        if sqlerrm <> 'You are not authorised to view these transferred records' then raise; end if;
      end;
      perform set_config('request.jwt.claim.sub','',true);

      if has_function_privilege('anon','public.verify_parent_access(text,text,text,text)','execute')
        or has_function_privilege('authenticated','public.verify_parent_access(text,text,text,text)','execute')
        or not has_function_privilege('service_role','public.verify_parent_access(text,text,text,text)','execute') then
        raise exception 'Parent verification function grants are too broad or missing service role';
      end if;

      select public.set_parent_pin('P/001/001',repeat('a',64),repeat('d',64),attempt_key) into activated;
      if activated is distinct from true then raise exception 'Transferred parent activation failed'; end if;

      verified := public.verify_parent_access('P/001/001',repeat('d',64),attempt_key,session_hash);
      if coalesce((verified->>'verified')::boolean,false) is not true then
        raise exception 'Transferred parent sign-in failed: %',verified;
      end if;

      restored := public.get_parent_portal_session(session_hash);
      if restored is null then raise exception 'Parent session did not restore'; end if;
      if restored#>>'{student,schoolName}' <> 'Original School' then
        raise exception 'Parent session crossed school boundary';
      end if;
      if (restored#>>'{fees,outstanding}')::numeric <> 75000 then
        raise exception 'Historical source-school fee balance missing: %',restored->'fees';
      end if;
      if jsonb_array_length(restored->'results') <> 1 then
        raise exception 'Published historical result missing: %',restored->'results';
      end if;
      if restored#>>'{results,0,subjects,0,grade}' <> 'A' then
        raise exception 'Published grade snapshot was recalculated instead of preserved: %',restored->'results';
      end if;
      if jsonb_array_length(restored->'notices') <> 1 then
        raise exception 'Parent notice missing: %',restored->'notices';
      end if;

      -- Expired sessions must not restore even when the access code is still active.
      update public.parent_portal_sessions set expires_at=now()-interval '1 second' where token_hash=session_hash;
      if public.get_parent_portal_session(session_hash) is not null then
        raise exception 'Expired parent session was restored';
      end if;

      -- A fresh session is created, then revoking its access code must invalidate it.
      verified := public.verify_parent_access('P/001/001',repeat('d',64),attempt_key,repeat('9',64));
      if coalesce((verified->>'verified')::boolean,false) is not true then
        raise exception 'Parent could not create a second session for revocation test';
      end if;
      update public.parent_access_codes set status='revoked'
      where id='50000000-0000-4000-8000-000000000001';
      if public.get_parent_portal_session(repeat('9',64)) is not null then
        raise exception 'Revoked parent access code left a live session';
      end if;

      if has_function_privilege('anon','public.get_parent_portal_session(text)','execute')
        or has_function_privilege('authenticated','public.get_parent_portal_session(text)','execute')
        or not has_function_privilege('service_role','public.get_parent_portal_session(text)','execute') then
        raise exception 'Parent session function grants are too broad or missing service role';
      end if;
      -- Five failed attempts from one opaque attempt key must trigger lockout.
      for attempt_number in 1..5 loop
        verified := public.verify_parent_access(
          'P/001/001',repeat('e',64),repeat('f',64),repeat('1',64)
        );
      end loop;
      if coalesce((verified->>'limited')::boolean,false) is not true then
        raise exception 'Parent sign-in did not enforce the five-attempt lockout: %',verified;
      end if;
      if not exists (
        select 1 from public.parent_portal_attempts
        where public.parent_portal_attempts.attempt_key=repeat('f',64) and public.parent_portal_attempts.attempts >= 5 and public.parent_portal_attempts.blocked_until > now()
      ) then
        raise exception 'Parent lockout state was not persisted';
      end if;

    end
    $test$;
  `;
  runPsql(sql);
});
