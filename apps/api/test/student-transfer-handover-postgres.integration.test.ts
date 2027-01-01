import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_TRANSFER_HANDOVER_TEST_DATABASE_URL;
const skipReason = databaseUrl ? false : "Set EDUMANAGER_TRANSFER_HANDOVER_TEST_DATABASE_URL to run transfer-handover PostgreSQL tests.";
const migration = await readFile(new URL("../../../supabase/migrations/20261220150217_student_transfer_records_handover.sql", import.meta.url), "utf8");

function runPsql(sql: string): string {
  assert.ok(databaseUrl);
  const result = spawnSync("psql", ["--no-psqlrc","--quiet","--tuples-only","--no-align","--set","ON_ERROR_STOP=1","--file","-","--dbname",databaseUrl], {
    input: sql, encoding: "utf8", maxBuffer: 1024 * 1024,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `psql failed: ${result.stderr}`);
  return result.stdout.trim();
}

test("accepted transfer creates a destination student, carries academic history, and leaves source finance intact", {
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
    create sequence public.test_student_id_seq;

    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function private.has_school_permission(p_school_id uuid,p_permission text)
      returns boolean language sql stable as $$ select true $$;

    create table public.schools(id uuid primary key,school_number text not null unique,status text not null,name text not null);
    create table public.users(id uuid primary key,auth_user_id uuid not null unique,status text not null);
    create table public.school_memberships(user_id uuid references public.users(id),school_id uuid references public.schools(id),status text,role text);
    create table public.academic_years(
      id uuid primary key,school_id uuid not null references public.schools(id),name text not null,
      starts_on date not null,ends_on date not null,status text not null,
      unique(school_id,id)
    );
    create table public.school_classes(
      id uuid primary key,school_id uuid not null references public.schools(id),academic_year_id uuid not null,
      name text not null,stream text,status text not null,
      unique(school_id,id),unique(school_id,id,academic_year_id),
      foreign key(school_id,academic_year_id) references public.academic_years(school_id,id)
    );
    create table public.students(
      id uuid primary key default gen_random_uuid(),school_id uuid not null references public.schools(id),
      student_id_number text not null,admission_number text not null,first_name text not null,last_name text not null,
      other_names text,date_of_birth date,admission_date date not null default current_date,status text not null default 'active',
      updated_at timestamptz not null default now(),
      sex text,nationality text,district text,traditional_authority text,village text,residential_address text,
      student_phone text,student_email text,previous_school text,original_stage_code text not null default 'P',
      unique(school_id,id),unique(school_id,admission_number),
      check(status in ('applicant','active','transferred','withdrawn','graduated','archived'))
    );
    create function public.test_assign_student_ids() returns trigger language plpgsql as $$
    begin
      if new.student_id_number is null then
        new.student_id_number := (select school_number from public.schools where id=new.school_id)||'/P/'||nextval('public.test_student_id_seq');
      end if;
      if new.admission_number is null then new.admission_number := 'ADM-'||nextval('public.test_student_id_seq'); end if;
      return new;
    end $$;
    create trigger test_student_ids before insert on public.students for each row execute function public.test_assign_student_ids();

    create table public.class_enrolments(
      id uuid primary key default gen_random_uuid(),school_id uuid not null,student_id uuid not null,class_id uuid not null,
      academic_year_id uuid not null,start_date date not null default current_date,end_date date,status text not null default 'active',
      updated_at timestamptz default now(),
      foreign key(school_id,student_id) references public.students(school_id,id),
      foreign key(school_id,class_id,academic_year_id) references public.school_classes(school_id,id,academic_year_id),
      check(status in ('active','completed','transferred','cancelled'))
    );
    create table public.guardians(id uuid primary key default gen_random_uuid(),school_id uuid not null, user_id uuid,full_name text not null,phone text,email text,
      foreign key(school_id) references public.schools(id),unique(school_id,id));
    create table public.student_guardians(
      id uuid primary key default gen_random_uuid(),school_id uuid not null,student_id uuid not null,guardian_id uuid not null,
      relationship text not null,is_primary boolean not null default false,can_receive_sms boolean not null default true,verified_at timestamptz,
      foreign key(school_id,student_id) references public.students(school_id,id),
      foreign key(school_id,guardian_id) references public.guardians(school_id,id),
      unique(school_id,student_id,guardian_id)
    );
    create table public.school_subjects(id uuid primary key,school_id uuid not null,name text not null);
    create table public.school_assessments(
      id uuid primary key,school_id uuid not null,academic_year_id uuid not null,subject_id uuid not null,
      title text not null,assessment_type text,assessment_date date,total_marks numeric,status text,published_at timestamptz
    );
    create table public.school_assessment_scores(
      id uuid primary key,school_id uuid not null,assessment_id uuid not null,student_id uuid not null,
      score_status text,marks numeric,remarks text,grade_code_snapshot text
    );
    create table public.attendance_sessions(
      id uuid primary key,school_id uuid not null,class_id uuid not null,academic_year_id uuid not null,
      attendance_date date not null,submitted_at timestamptz
    );
    create table public.attendance_records(
      id uuid primary key,school_id uuid not null,session_id uuid not null,student_id uuid not null,status text,remarks text
    );
    create table public.student_invoices(id uuid primary key,school_id uuid not null,student_id uuid not null,invoice_number text not null);

    create table public.student_transfer_requests(
      id uuid primary key default gen_random_uuid(),student_id uuid not null references public.students(id),
      source_school_id uuid not null references public.schools(id),destination_school_id uuid not null references public.schools(id),
      transfer_code text not null unique,status text not null default 'pending',
      requested_by uuid not null references public.users(id),accepted_by uuid references public.users(id),
      declined_by uuid references public.users(id),created_at timestamptz not null default now(),
      expires_at timestamptz not null default now()+interval '14 days',accepted_at timestamptz,declined_at timestamptz,
      constraint student_transfer_requests_status_check check(status in ('pending','accepted','declined','expired','cancelled')),
      check(source_school_id<>destination_school_id)
    );

    insert into public.schools values
      ('20000000-0000-4000-8000-000000000001','001','active','Source Academy'),
      ('20000000-0000-4000-8000-000000000002','002','active','Destination Academy'),
      ('20000000-0000-4000-8000-000000000003','003','active','Second Destination Academy');
    insert into public.users values
      ('10000000-0000-4000-8000-000000000001','11000000-0000-4000-8000-000000000001','active'),
      ('10000000-0000-4000-8000-000000000002','11000000-0000-4000-8000-000000000002','active'),
      ('10000000-0000-4000-8000-000000000003','11000000-0000-4000-8000-000000000003','active');
    insert into public.school_memberships values
      ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','active','school_owner'),
      ('10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','active','school_admin'),
      ('10000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000003','active','school_admin');
    insert into public.academic_years values
      ('40000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','2026','2026-01-01','2026-12-31','active'),
      ('40000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','2026','2026-01-01','2026-12-31','active'),
      ('40000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000003','2026','2026-01-01','2026-12-31','active');
    insert into public.school_classes values
      ('50000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','Form 1','A','active'),
      ('50000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000002','Form 2','B','active'),
      ('50000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000003','40000000-0000-4000-8000-000000000003','Form 3','C','active');
    insert into public.students(id,school_id,student_id_number,admission_number,first_name,last_name,status,original_stage_code)
    values('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','P/001/001','ADM-SRC-001','Test','Learner','active','P');
    insert into public.class_enrolments(school_id,student_id,class_id,academic_year_id,start_date,status)
    values('20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','2026-01-01','active');
    insert into public.guardians(id,school_id,full_name,phone,email)
    values('60000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Guardian One','+265888000001','guardian@example.invalid');
    insert into public.student_guardians(school_id,student_id,guardian_id,relationship,is_primary)
    values('20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001','Parent',true);
    insert into public.school_subjects values('70000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Mathematics');
    insert into public.school_assessments values('80000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','70000000-0000-4000-8000-000000000001','Mid Term','Test','2026-05-01',100,'published',now());
    insert into public.school_assessment_scores values('81000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','80000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','scored',85,'Good','A');
    insert into public.attendance_sessions values('90000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','2026-05-02',now());
    insert into public.attendance_records values('91000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','90000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','present','');
    insert into public.student_invoices values('a1000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','INV-SOURCE-001');
    insert into public.student_transfer_requests(student_id,source_school_id,destination_school_id,transfer_code,status,requested_by,accepted_by,accepted_at)
    values
      ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002','TR-HANDOVER-001','accepted','10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002',now()),
      ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000003','TR-HANDOVER-002','accepted','10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000003',now());

    ${migration}

    do $test$
    declare
      result record;
      source_status text;
      source_enrolment_status text;
      destination_school uuid;
      copied_guardians integer;
      invoice_count integer;
      snapshot jsonb;
    begin
      -- The source-school administrator must not complete the receiving school's handover.
      perform set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000001',true);
      begin
        perform * from public.complete_student_transfer(
          'TR-HANDOVER-001','50000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000002'
        );
        raise exception 'Source-school administrator unexpectedly completed destination handover';
      exception when others then
        if sqlerrm <> 'Only an authorised destination school administrator can complete this handover' then raise; end if;
      end;

      perform set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000002',true);
      select * into result from public.complete_student_transfer(
        'TR-HANDOVER-001','50000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000002'
      );
      if result.transfer_status <> 'completed' then raise exception 'Transfer did not complete'; end if;
      select school_id into destination_school from public.students where id=result.destination_student_id;
      if destination_school <> '20000000-0000-4000-8000-000000000002' then raise exception 'New student is not owned by destination school'; end if;
      if result.destination_student_id_number = 'P/001/001' then raise exception 'Destination ID was not regenerated'; end if;
      select status into source_status from public.students where id='30000000-0000-4000-8000-000000000001';
      if source_status <> 'transferred' then raise exception 'Source student was not marked transferred'; end if;
      select status into source_enrolment_status from public.class_enrolments where student_id='30000000-0000-4000-8000-000000000001';
      if source_enrolment_status <> 'transferred' then raise exception 'Source enrolment was not closed'; end if;
      select count(*) into copied_guardians from public.student_guardians where student_id=result.destination_student_id and school_id='20000000-0000-4000-8000-000000000002' and can_receive_sms=false and verified_at is null;
      if copied_guardians <> 1 or result.guardian_count <> 1 then raise exception 'Guardian was not copied with consent reset'; end if;
      select count(*) into invoice_count from public.student_invoices where student_id='30000000-0000-4000-8000-000000000001' and school_id='20000000-0000-4000-8000-000000000001';
      if invoice_count <> 1 then raise exception 'Source invoice was moved or deleted'; end if;
      select academic_history_snapshot into snapshot from public.student_transfer_requests where transfer_code='TR-HANDOVER-001';
      if jsonb_array_length(snapshot->'assessments') <> 1 or jsonb_array_length(snapshot->'attendance') <> 1 then
        raise exception 'Academic or attendance history was not captured';
      end if;
      -- Idempotency: retrying the same handover must return the same destination record.
      select * into result from public.complete_student_transfer(
        'TR-HANDOVER-001','50000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000002'
      );
      if (select count(*) from public.students where school_id='20000000-0000-4000-8000-000000000002') <> 1 then
        raise exception 'Repeated handover created a duplicate destination student';
      end if;

      -- A different accepted transfer must not create a second destination record.
      perform set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000003',true);
      begin
        perform * from public.complete_student_transfer(
          'TR-HANDOVER-002','50000000-0000-4000-8000-000000000003','40000000-0000-4000-8000-000000000003'
        );
        raise exception 'Student was handed over to a second destination';
      exception when others then
        if sqlerrm <> 'The source student record is not available for transfer' then raise; end if;
      end;
      if (select count(*) from public.students where school_id='20000000-0000-4000-8000-000000000003') <> 0 then
        raise exception 'Second destination student was unexpectedly created';
      end if;
    end
    $test$;
  `;
  runPsql(sql);
});
