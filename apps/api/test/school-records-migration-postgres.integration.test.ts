import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_SCHOOL_RECORDS_TEST_DATABASE_URL;
const skipReason = databaseUrl
  ? false
  : "Set EDUMANAGER_SCHOOL_RECORDS_TEST_DATABASE_URL to run disposable PostgreSQL school-record migration tests.";

const initialMigration = await readFile(
  new URL("../../../supabase/migrations/20261111174756_initial_school_tenancy_foundation.sql", import.meta.url), "utf8",
);
const alignmentMigration = await readFile(
  new URL("../../../supabase/migrations/20261112153700_align_identity_schema_contracts.sql", import.meta.url), "utf8",
);
const schoolRecordsMigration = await readFile(
  new URL("../../../supabase/migrations/20261202190000_school_records_foundation.sql", import.meta.url), "utf8",
);
const authMappingMigration = await readFile(
  new URL("../../../supabase/migrations/20261203090000_supabase_auth_identity_mapping.sql", import.meta.url), "utf8",
);
const authReadPoliciesMigration = await readFile(
  new URL("../../../supabase/migrations/20261203100000_school_records_authenticated_read_policies.sql", import.meta.url), "utf8",
);
const runtimeRolePoliciesMigration = await readFile(
  new URL("../../../supabase/migrations/20261203110000_scope_transaction_rls_to_runtime_role.sql", import.meta.url), "utf8",
);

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

function resetSchema(): void {
  runPsql(`
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE 'CREATE ROLE anon NOLOGIN'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE 'CREATE ROLE authenticated NOLOGIN'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE 'CREATE ROLE service_role NOLOGIN'; END IF;
END
$roles$;
DROP SCHEMA IF EXISTS public CASCADE;
DROP SCHEMA IF EXISTS auth CASCADE;
CREATE SCHEMA public AUTHORIZATION CURRENT_USER;
GRANT ALL ON SCHEMA public TO PUBLIC;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
`);
}

test("school-record migration enforces tenant isolation and same-school relationships on PostgreSQL 17", {
  skip: skipReason,
  timeout: 30_000,
}, () => {
  if (!databaseUrl) return;
  const suffix = randomBytes(5).toString("hex");
  const runtimeRole = `edumanager_school_runtime_${suffix}`;
  const role = `"${runtimeRole}"`;
  const userA = "10000000-0000-4000-8000-000000000001";
  const userB = "10000000-0000-4000-8000-000000000002";
  const teacherUser = "10000000-0000-4000-8000-000000000003";
  const authA = "11000000-0000-4000-8000-000000000001";
  const authB = "11000000-0000-4000-8000-000000000002";
  const authTeacher = "11000000-0000-4000-8000-000000000003";
  const schoolA = "20000000-0000-4000-8000-000000000001";
  const schoolB = "20000000-0000-4000-8000-000000000002";
  const studentA = "30000000-0000-4000-8000-000000000001";
  const studentB = "30000000-0000-4000-8000-000000000002";
  const guardianA = "40000000-0000-4000-8000-000000000001";
  const yearA = "50000000-0000-4000-8000-000000000001";
  const classA = "60000000-0000-4000-8000-000000000001";

  resetSchema();
  runPsql(initialMigration);
  runPsql(alignmentMigration);
  runPsql(schoolRecordsMigration);
  runPsql(authMappingMigration);
  runPsql(authReadPoliciesMigration);
  runPsql(runtimeRolePoliciesMigration);
  runPsql(`
CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT edumanager_runtime TO ${role};
GRANT USAGE ON SCHEMA public TO ${role};
GRANT SELECT ON public.school_memberships TO ${role};
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.academic_years, public.academic_terms, public.school_classes,
  public.students, public.guardians, public.student_guardians, public.class_enrolments
TO ${role};

INSERT INTO public.users (id, email, full_name, auth_user_id) VALUES
  ('${userA}', 'a@example.test', 'User A', '${authA}'),
  ('${userB}', 'b@example.test', 'User B', '${authB}'),
  ('${teacherUser}', 'teacher@example.test', 'Teacher', '${authTeacher}');
INSERT INTO public.schools (id, name, slug, status) VALUES
  ('${schoolA}', 'School A', 'school-a', 'active'),
  ('${schoolB}', 'School B', 'school-b', 'active');
INSERT INTO public.school_memberships (school_id, user_id, role, status) VALUES
  ('${schoolA}', '${userA}', 'school_admin', 'active'),
  ('${schoolB}', '${userB}', 'school_admin', 'active'),
  ('${schoolA}', '${teacherUser}', 'teacher', 'active');
INSERT INTO public.students (id, school_id, admission_number, first_name, last_name) VALUES
  ('${studentA}', '${schoolA}', 'A-001', 'Student', 'A'),
  ('${studentB}', '${schoolB}', 'B-001', 'Student', 'B');
INSERT INTO public.academic_years (id, school_id, name, starts_on, ends_on) VALUES
  ('${yearA}', '${schoolA}', '2026', '2026-01-01', '2026-12-31');
INSERT INTO public.school_classes (id, school_id, academic_year_id, name) VALUES
  ('${classA}', '${schoolA}', '${yearA}', 'Standard 1');
INSERT INTO public.guardians (id, school_id, full_name) VALUES
  ('${guardianA}', '${schoolA}', 'Guardian A');
`);

  const visibleToA = runPsql(`
BEGIN;
SET LOCAL ROLE ${role};
SELECT set_config('app.user_id', '${userA}', true);
SELECT set_config('app.school_id', '${schoolA}', true);
SELECT string_agg(admission_number, ',' ORDER BY admission_number) FROM public.students;
COMMIT;
`);
  assert.equal(visibleToA.split("\n").at(-1), "A-001", "School A must not see School B's student");

  const inserted = runPsql(`
BEGIN;
SET LOCAL ROLE ${role};
SELECT set_config('app.user_id', '${userA}', true);
SELECT set_config('app.school_id', '${schoolA}', true);
INSERT INTO public.students (school_id, admission_number, first_name, last_name)
VALUES ('${schoolA}', 'A-002', 'Second', 'Student');
SELECT count(*) FROM public.students;
COMMIT;
`);
  assert.equal(inserted.split("\n").at(-1), "2", "A member can insert a student in their own school");

  runPsql(`
BEGIN;
SET LOCAL ROLE ${role};
SELECT set_config('app.user_id', '${userA}', true);
SELECT set_config('app.school_id', '${schoolA}', true);
INSERT INTO public.students (school_id, admission_number, first_name, last_name)
VALUES ('${schoolB}', 'B-002', 'Cross', 'Tenant');
COMMIT;
`, true);

  const changedRows = runPsql(`
BEGIN;
SET LOCAL ROLE ${role};
SELECT set_config('app.user_id', '${userA}', true);
SELECT set_config('app.school_id', '${schoolA}', true);
WITH changed AS (UPDATE public.students SET last_name = 'Changed' WHERE id = '${studentB}' RETURNING id)
SELECT count(*) FROM changed;
COMMIT;
`);
  assert.equal(changedRows.split("\n").at(-1), "0", "School A must not update School B's student");

  runPsql(`
BEGIN;
SET LOCAL ROLE ${role};
SELECT set_config('app.user_id', '${userA}', true);
SELECT set_config('app.school_id', '${schoolA}', true);
INSERT INTO public.student_guardians (school_id, student_id, guardian_id, relationship)
VALUES ('${schoolA}', '${studentB}', '${guardianA}', 'Parent');
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE ${role};
SELECT set_config('app.user_id', '${userA}', true);
SELECT set_config('app.school_id', '${schoolA}', true);
INSERT INTO public.class_enrolments (school_id, student_id, class_id, academic_year_id)
VALUES ('${schoolA}', '${studentB}', '${classA}', '${yearA}');
COMMIT;
`, true);

  const adminVisible = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT string_agg(admission_number, ',' ORDER BY admission_number) FROM public.students;
COMMIT;
`);
  assert.equal(adminVisible.split("\n").at(-1), "A-001,A-002", "School admin must see only their school's students");

  const otherSchoolVisible = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authB}', true);
SELECT string_agg(admission_number, ',' ORDER BY admission_number) FROM public.students;
COMMIT;
`);
  assert.equal(otherSchoolVisible.split("\n").at(-1), "B-001", "School B admin must not see School A students");

  const teacherVisible = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authTeacher}', true);
SELECT count(*) FROM public.students;
COMMIT;
`);
  assert.equal(teacherVisible.split("\n").at(-1), "0", "Teachers must not receive broad student-record access");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
INSERT INTO public.students (school_id, admission_number, first_name, last_name)
VALUES ('${schoolA}', 'A-003', 'Blocked', 'Write');
COMMIT;
`, true);

  const inactiveMembershipVisible = runPsql(`
UPDATE public.school_memberships SET status = 'suspended'
WHERE school_id = '${schoolA}' AND user_id = '${userA}';
BEGIN;
SET LOCAL ROLE ${role};
SELECT set_config('app.user_id', '${userA}', true);
SELECT set_config('app.school_id', '${schoolA}', true);
SELECT count(*) FROM public.students;
COMMIT;
`);
  assert.equal(inactiveMembershipVisible.split("\n").at(-1), "0", "Suspended membership must lose tenant visibility");

  runPsql(`DROP OWNED BY ${role}; DROP ROLE ${role};`);
});
