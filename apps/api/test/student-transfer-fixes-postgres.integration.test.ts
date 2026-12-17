import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_TRANSFER_FIX_TEST_DATABASE_URL;
const skipReason = databaseUrl
  ? false
  : "Set EDUMANAGER_TRANSFER_FIX_TEST_DATABASE_URL to run student-transfer PostgreSQL migration tests.";

const migration = await readFile(
  new URL("../../../supabase/migrations/20261217072026_fix_student_transfer_expiry_and_enumeration.sql", import.meta.url),
  "utf8",
);

function runPsql(sql: string): string {
  assert.ok(databaseUrl);
  const result = spawnSync("psql", [
    "--no-psqlrc", "--quiet", "--tuples-only", "--no-align",
    "--set", "ON_ERROR_STOP=1", "--file", "-", "--dbname", databaseUrl,
  ], { input: sql, encoding: "utf8", maxBuffer: 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `psql failed: ${result.stderr}`);
  return result.stdout.trim();
}

test("student-transfer migration prevents ID enumeration and persists expired status", {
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

    create function auth.uid() returns uuid
    language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

    create function private.has_school_permission(p_school_id uuid, p_permission text)
    returns boolean language sql stable
    as $$ select true $$;

    create table public.schools (
      id uuid primary key,
      school_number text not null unique,
      status text not null,
      name text not null
    );
    create table public.users (
      id uuid primary key,
      auth_user_id uuid not null unique,
      status text not null
    );
    create table public.students (
      id uuid primary key,
      school_id uuid not null references public.schools(id),
      student_id_number text not null,
      first_name text not null,
      other_names text,
      last_name text
    );
    create table public.school_memberships (
      user_id uuid not null references public.users(id),
      school_id uuid not null references public.schools(id),
      status text not null,
      role text not null
    );
    create table public.student_transfer_requests (
      id uuid primary key default gen_random_uuid(),
      student_id uuid not null references public.students(id),
      source_school_id uuid not null references public.schools(id),
      destination_school_id uuid not null references public.schools(id),
      transfer_code text not null unique,
      status text not null default 'pending',
      requested_by uuid not null references public.users(id),
      accepted_by uuid references public.users(id),
      declined_by uuid references public.users(id),
      created_at timestamptz not null default now(),
      expires_at timestamptz not null,
      accepted_at timestamptz,
      declined_at timestamptz
    );

    insert into public.schools values
      ('20000000-0000-4000-8000-000000000001','001','active','Source School'),
      ('20000000-0000-4000-8000-000000000002','002','active','Destination School');
    insert into public.users values
      ('10000000-0000-4000-8000-000000000001','11000000-0000-4000-8000-000000000001','active'),
      ('10000000-0000-4000-8000-000000000002','11000000-0000-4000-8000-000000000002','active');
    insert into public.students values
      ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','P/001/001','Test','Student','One');
    insert into public.school_memberships values
      ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','active','school_owner'),
      ('10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','active','school_admin');

    ${migration}

    do $test$
    declare
      missing_error text;
      forbidden_error text;
      created_code text;
      result_status text;
    begin
      perform set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000002',true);
      begin
        perform * from public.initiate_student_transfer('NO-SUCH-ID','002');
      exception when others then
        missing_error := sqlerrm;
      end;
      begin
        perform * from public.initiate_student_transfer('P/001/001','002');
      exception when others then
        forbidden_error := sqlerrm;
      end;
      if missing_error is distinct from forbidden_error then
        raise exception 'Student ID enumeration remains possible: missing=%, forbidden=%', missing_error, forbidden_error;
      end if;

      perform set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000001',true);
      select transfer_code into created_code
      from public.initiate_student_transfer('P/001/001','002');
      if created_code is null then raise exception 'Authorised transfer initiation failed'; end if;

      insert into public.student_transfer_requests(
        student_id, source_school_id, destination_school_id, transfer_code,
        requested_by, expires_at
      ) values (
        '30000000-0000-4000-8000-000000000001',
        '20000000-0000-4000-8000-000000000001',
        '20000000-0000-4000-8000-000000000002',
        'TR-EXPIRED0001',
        '10000000-0000-4000-8000-000000000001',
        now() - interval '1 minute'
      );

      perform set_config('request.jwt.claim.sub','11000000-0000-4000-8000-000000000002',true);
      select transfer_status into result_status
      from public.accept_student_transfer('TR-EXPIRED0001');
      if result_status <> 'expired' then
        raise exception 'Expired transfer should return expired, got %', result_status;
      end if;
      if (select status from public.student_transfer_requests where transfer_code='TR-EXPIRED0001') <> 'expired' then
        raise exception 'Expired status did not persist';
      end if;
    end
    $test$;
  `;
  runPsql(sql);
});
