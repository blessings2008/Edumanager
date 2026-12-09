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
const financeMigration = await readFile(
  new URL("../../../supabase/migrations/20261208130000_finance_fee_ledger_foundation.sql", import.meta.url), "utf8",
);
const financeInvoiceDraftMigration = await readFile(
  new URL("../../../supabase/migrations/20261208210000_finance_invoice_draft_rpc.sql", import.meta.url), "utf8",
);
const financeWriteRpcOnlyMigration = await readFile(
  new URL("../../../supabase/migrations/20261208230000_finance_write_rpc_only.sql", import.meta.url), "utf8",
);
const financeFeeSetupMigration = await readFile(
  new URL("../../../supabase/migrations/20261209090000_finance_fee_setup_rpcs.sql", import.meta.url), "utf8",
);
const attendanceMigration = await readFile(
  new URL("../../../supabase/migrations/20261206150000_student_attendance_management.sql", import.meta.url), "utf8",
);
const attendanceReportingMigration = await readFile(
  new URL("../../../supabase/migrations/20261207100000_attendance_reporting.sql", import.meta.url), "utf8",
);
const attendanceParentAlertsMigration = await readFile(
  new URL("../../../supabase/migrations/20261209150000_attendance_parent_absence_alerts.sql", import.meta.url), "utf8",
);
const staffAttendanceMigration = await readFile(
  new URL("../../../supabase/migrations/20261209160000_staff_attendance_register.sql", import.meta.url), "utf8",
);
const schoolNoticesMigration = await readFile(
  new URL("../../../supabase/migrations/20261209170000_school_notices.sql", import.meta.url), "utf8",
);
const schoolSettingsMigration = await readFile(
  new URL("../../../supabase/migrations/20261209180000_school_settings_management.sql", import.meta.url), "utf8",
);
const schoolSubjectsMigration = await readFile(
  new URL("../../../supabase/migrations/20261209190000_school_subjects_and_class_assignments.sql", import.meta.url), "utf8",
);
const staffHrMigration = await readFile(
  new URL("../../../supabase/migrations/20261209200000_staff_hr_management.sql", import.meta.url), "utf8",
);
const assessmentsMigration = await readFile(
  new URL("../../../supabase/migrations/20261209210000_school_assessments_and_results.sql", import.meta.url), "utf8",
);
const gradingScalesMigration = await readFile(
  new URL("../../../supabase/migrations/20261209215000_school_grading_scales.sql", import.meta.url), "utf8",
);
const parentResultsMigration = await readFile(
  new URL("../../../supabase/migrations/20261209220000_parent_portal_published_results.sql", import.meta.url), "utf8",
);
const guardianManagementMigration = await readFile(
  new URL("../../../supabase/migrations/20261209230000_student_guardian_management.sql", import.meta.url), "utf8",
);
const staffDocumentsMigration = await readFile(
  new URL("../../../supabase/migrations/20261209235000_staff_hr_document_management.sql", import.meta.url), "utf8",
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
DROP SCHEMA IF EXISTS private CASCADE;
DROP SCHEMA IF EXISTS storage CASCADE;
CREATE SCHEMA public AUTHORIZATION CURRENT_USER;
GRANT ALL ON SCHEMA public TO PUBLIC;
CREATE SCHEMA auth;
CREATE SCHEMA private;
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (
  id text primary key,
  name text not null,
  public boolean not null default false,
  file_size_limit bigint,
  allowed_mime_types text[]
);
CREATE TABLE storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text not null references storage.buckets(id),
  name text not null,
  unique(bucket_id,name)
);
CREATE FUNCTION storage.foldername(name text) RETURNS text[]
LANGUAGE sql IMMUTABLE
AS $$ SELECT CASE WHEN strpos(name,'/')=0 THEN ARRAY[]::text[]
  ELSE string_to_array(regexp_replace(name,'/[^/]*$',''),'/') END $$;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO authenticated;
GRANT SELECT,INSERT,DELETE ON storage.objects TO authenticated;
GRANT USAGE ON SCHEMA private TO authenticated;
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
  const financeReaderUser = "10000000-0000-4000-8000-000000000004";
  const authA = "11000000-0000-4000-8000-000000000001";
  const authB = "11000000-0000-4000-8000-000000000002";
  const authTeacher = "11000000-0000-4000-8000-000000000003";
  const authFinanceReader = "11000000-0000-4000-8000-000000000004";
  const schoolA = "20000000-0000-4000-8000-000000000001";
  const schoolB = "20000000-0000-4000-8000-000000000002";
  const studentA = "30000000-0000-4000-8000-000000000001";
  const studentB = "30000000-0000-4000-8000-000000000002";
  const guardianA = "40000000-0000-4000-8000-000000000001";
  const yearA = "50000000-0000-4000-8000-000000000001";
  const termA = "51000000-0000-4000-8000-000000000001";
  const classA = "60000000-0000-4000-8000-000000000001";
  const categoryA = "71000000-0000-4000-8000-000000000001";
  const invoiceA = "72000000-0000-4000-8000-000000000001";
  const adjustmentA = "73000000-0000-4000-8000-000000000001";

  resetSchema();
  runPsql(initialMigration);
  runPsql(alignmentMigration);
  runPsql(schoolRecordsMigration);
  runPsql(authMappingMigration);
  runPsql(authReadPoliciesMigration);
  runPsql(runtimeRolePoliciesMigration);
  runPsql(`
CREATE OR REPLACE FUNCTION private.school_role_permissions(p_role text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE p_role
    WHEN 'school_owner' THEN ARRAY['school:read','school:manage','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read']::text[]
    WHEN 'school_admin' THEN ARRAY['school:read','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read']::text[]
    WHEN 'school_staff' THEN ARRAY['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','finance:read','reports:read']::text[]
    WHEN 'teacher' THEN ARRAY['school:read','students:read','attendance:read','attendance:write','academics:read','academics:write']::text[]
    ELSE ARRAY[]::text[]
  END
$$;
CREATE OR REPLACE FUNCTION private.has_school_permission(p_school_id uuid, p_permission text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.school_memberships m
    JOIN public.schools s ON s.id=m.school_id AND s.status='active'
    JOIN public.users u ON u.id=m.user_id AND u.status='active'
    WHERE m.school_id=p_school_id AND m.status='active'
      AND u.auth_user_id=auth.uid()
      AND p_permission = ANY(private.school_role_permissions(m.role))
  )
$$;
GRANT EXECUTE ON FUNCTION private.has_school_permission(uuid,text) TO authenticated;
`);
  runPsql(financeMigration);
  runPsql(financeInvoiceDraftMigration);
  runPsql(financeWriteRpcOnlyMigration);
  runPsql(financeFeeSetupMigration);
  runPsql(attendanceMigration);
  runPsql(attendanceReportingMigration);
  runPsql(attendanceParentAlertsMigration);
  runPsql(staffAttendanceMigration);
  runPsql(schoolNoticesMigration);
  // The focused migration harness omits the onboarding and permanent school-code
  // migrations, so mirror their school profile columns before testing settings RPCs.
  runPsql(`
ALTER TABLE public.schools
  ADD COLUMN school_number text,
  ADD COLUMN school_type text NOT NULL DEFAULT 'other',
  ADD COLUMN education_levels text[] NOT NULL DEFAULT ARRAY['primary']::text[],
  ADD COLUMN registration_number text,
  ADD COLUMN phone text,
  ADD COLUMN email text,
  ADD COLUMN website text,
  ADD COLUMN district text,
  ADD COLUMN physical_address text;
`);
  runPsql(schoolSettingsMigration);
  runPsql(schoolSubjectsMigration);
  runPsql(staffHrMigration);
  // The focused harness does not run the permanent student-ID migration.
  runPsql(`ALTER TABLE public.students ADD COLUMN student_id_number text;`);
  runPsql(assessmentsMigration);
  runPsql(gradingScalesMigration);
  // The focused test schema does not run the full parent-access migration.
  runPsql(`
CREATE TABLE public.parent_access_codes (
  id uuid primary key, school_id uuid not null, student_id uuid not null,
  guardian_id uuid not null, code_hash text not null, status text not null, revoked_at timestamptz
);
CREATE TABLE public.parent_portal_sessions (
  id uuid primary key, access_code_id uuid not null, school_id uuid not null,
  student_id uuid not null, guardian_id uuid not null, token_hash text not null,
  expires_at timestamptz not null, last_seen_at timestamptz, revoked_at timestamptz
);
`);
  runPsql(parentResultsMigration);
  runPsql(guardianManagementMigration);
  runPsql(staffDocumentsMigration);
  const guardianRpcSecurity = runPsql(`
SELECT n.nspname || ':' || p.prosecdef::text
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE p.oid='public.save_student_guardians(uuid,uuid,jsonb)'::regprocedure;
`).split("\n").at(-1);
  assert.equal(guardianRpcSecurity, "public:false", "Public guardian RPC must be invoker-only");
  const guardianPrivateSecurity = runPsql(`
SELECT n.nspname || ':' || p.prosecdef::text
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE p.oid='private.save_student_guardians(uuid,uuid,jsonb)'::regprocedure;
`).split("\n").at(-1);
  assert.equal(guardianPrivateSecurity, "private:true", "Privileged guardian implementation must remain in private schema");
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
  ('${teacherUser}', 'teacher@example.test', 'Teacher', '${authTeacher}'),
  ('${financeReaderUser}', 'finance@example.test', 'Finance Reader', '${authFinanceReader}');
INSERT INTO public.schools (id, name, slug, status) VALUES
  ('${schoolA}', 'School A', 'school-a', 'active'),
  ('${schoolB}', 'School B', 'school-b', 'active');
INSERT INTO public.school_memberships (school_id, user_id, role, status) VALUES
  ('${schoolA}', '${userA}', 'school_admin', 'active'),
  ('${schoolB}', '${userB}', 'school_admin', 'active'),
  ('${schoolA}', '${teacherUser}', 'teacher', 'active'),
  ('${schoolA}', '${financeReaderUser}', 'school_staff', 'active');
INSERT INTO public.students (id, school_id, admission_number, first_name, last_name) VALUES
  ('${studentA}', '${schoolA}', 'A-001', 'Student', 'A'),
  ('${studentB}', '${schoolB}', 'B-001', 'Student', 'B');
INSERT INTO public.academic_years (id, school_id, name, starts_on, ends_on) VALUES
  ('${yearA}', '${schoolA}', '2026', '2026-01-01', '2026-12-31');
INSERT INTO public.school_classes (id, school_id, academic_year_id, name) VALUES
  ('${classA}', '${schoolA}', '${yearA}', 'Standard 1');
INSERT INTO public.academic_terms (id,school_id,academic_year_id,name,starts_on,ends_on,status)
VALUES ('${termA}','${schoolA}','${yearA}','Term 1','2026-01-01','2026-06-30','active');
INSERT INTO public.guardians (id, school_id, full_name, phone, email) VALUES
  ('${guardianA}', '${schoolA}', 'Guardian A', '+265888000111', 'guardian@example.test');
UPDATE public.academic_years SET status='active' WHERE id='${yearA}';
INSERT INTO public.student_guardians (school_id,student_id,guardian_id,relationship,is_primary,can_receive_sms)
VALUES ('${schoolA}','${studentA}','${guardianA}','Parent',true,true);
INSERT INTO public.class_enrolments (school_id,student_id,class_id,academic_year_id,start_date,status)
VALUES ('${schoolA}','${studentA}','${classA}','${yearA}','2026-01-01','active');
`);

  // Guardian changes must be atomic, tenant-scoped, audited and revoke parent
  // access when a guardian is removed from the student's linked contacts.
  const guardianSave = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_student_guardians(
  '${schoolA}','${studentA}',
  jsonb_build_array(
    jsonb_build_object('guardian_id','${guardianA}','full_name','Guardian A Updated','phone','+265888000111','email','guardian@example.test','relationship','Mother','is_primary',true,'can_receive_sms',true),
    jsonb_build_object('full_name','Guardian B','phone','+265888000222','email','guardian-b@example.test','relationship','Father','is_primary',false,'can_receive_sms',false)
  )
)->>'guardian_count';
COMMIT;
`);
  assert.equal(guardianSave.split("\n").at(-1), "2", "Guardian RPC should add and update contacts in one transaction");
  const guardianB = runPsql(`SELECT id FROM public.guardians WHERE school_id='${schoolA}' AND full_name='Guardian B';`).split("\n").at(-1);
  assert.match(guardianB ?? "", /^[0-9a-f-]{36}$/i, "New guardian should be created within the selected school");
  runPsql(`INSERT INTO public.parent_access_codes(id,school_id,student_id,guardian_id,code_hash,status)
    VALUES ('77000000-0000-4000-8000-000000000001','${schoolA}','${studentA}','${guardianB}','${"a".repeat(64)}','active');`);
  runPsql(`INSERT INTO public.parent_portal_sessions(id,access_code_id,school_id,student_id,guardian_id,token_hash,expires_at)
    VALUES ('78000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000001','${schoolA}','${studentA}','${guardianB}','${"b".repeat(64)}',now()+interval '1 hour');`);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_student_guardians(
  '${schoolA}','${studentA}',
  jsonb_build_array(jsonb_build_object('guardian_id','${guardianA}','full_name','Guardian A Updated','phone','+265888000111','email','guardian@example.test','relationship','Mother','is_primary',true,'can_receive_sms',true))
);
COMMIT;
`);
  const removedGuardian = runPsql(`SELECT count(*) FROM public.student_guardians WHERE school_id='${schoolA}' AND student_id='${studentA}' AND guardian_id='${guardianB}';`);
  assert.equal(removedGuardian.split("\n").at(-1),"0","Removed guardian should no longer be linked to the student");
  const revokedGuardianCode = runPsql(`SELECT status || ':' || (revoked_at IS NOT NULL)::text FROM public.parent_access_codes WHERE id='77000000-0000-4000-8000-000000000001';`);
  assert.equal(revokedGuardianCode.split("\n").at(-1),"revoked:true","Removing a guardian must revoke their active parent access code");
  const revokedGuardianSession = runPsql(`SELECT (revoked_at IS NOT NULL)::text FROM public.parent_portal_sessions WHERE id='78000000-0000-4000-8000-000000000001';`);
  assert.equal(revokedGuardianSession.split("\n").at(-1),"true","Removing a guardian must revoke their active parent portal sessions");
  const guardianAudit = runPsql(`SELECT count(*) FROM public.audit_events WHERE school_id='${schoolA}' AND action='student.guardians.updated' AND entity_id='${studentA}';`);
  assert.equal(guardianAudit.split("\n").at(-1),"2","Each successful guardian update should create an audit event");
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.save_student_guardians('${schoolA}','${studentA}','[]'::jsonb);
COMMIT;
`, true);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_student_guardians('${schoolA}','${studentA}',
  jsonb_build_array(jsonb_build_object('guardian_id','${guardianB}','full_name','Cross School','relationship','Parent','is_primary',true)));
COMMIT;
`, true);
  const invalidPrimary = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_student_guardians('${schoolA}','${studentA}',
  jsonb_build_array(jsonb_build_object('full_name','Guardian A','relationship','Mother','is_primary',false)));
COMMIT;
`, true);
  assert.ok(invalidPrimary !== undefined, "Guardian changes without exactly one primary contact must be rejected");

  runPsql(`
INSERT INTO public.attendance_sessions (
  school_id,class_id,academic_year_id,attendance_date,status,marked_by,submitted_at
) VALUES (
  '${schoolA}','${classA}','${yearA}','2026-05-03','submitted','${userA}',now()
);
INSERT INTO public.attendance_records (school_id,session_id,student_id,status,marked_by)
SELECT '${schoolA}',id,'${studentA}','absent','${userA}'
FROM public.attendance_sessions
WHERE school_id='${schoolA}' AND class_id='${classA}' AND attendance_date='2026-05-03';
`);
const pendingParentAlert = runPsql(`
SELECT channel || ':' || status
FROM public.attendance_parent_alerts
WHERE school_id='${schoolA}' AND student_id='${studentA}';
`);
assert.equal(pendingParentAlert.split("\n").at(-1),"sms:pending_review",
  "Submitting an absent student should create one reviewable SMS alert without sending it");

  // Exercise the real register RPC: draft saves must not alert, but submitting that
  // same register must queue the absent student's guardian alert.
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_student_attendance_register(
  '${schoolA}','${classA}','2026-05-05',
  '[{"student_id":"${studentA}","status":"absent","remarks":null}]'::jsonb,
  false
);
COMMIT;
`);
  const draftRegisterAlertCount = runPsql(`
SELECT count(*) FROM public.attendance_parent_alerts
WHERE school_id='${schoolA}' AND attendance_record_id IN (
  SELECT ar.id FROM public.attendance_records ar
  JOIN public.attendance_sessions s ON s.id=ar.session_id
  WHERE s.school_id='${schoolA}' AND s.attendance_date='2026-05-05'
);
`);
  assert.equal(draftRegisterAlertCount.split("\n").at(-1),"0",
    "Saving a draft attendance register must not queue parent alerts");
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_student_attendance_register(
  '${schoolA}','${classA}','2026-05-05',
  '[{"student_id":"${studentA}","status":"absent","remarks":null}]'::jsonb,
  true
);
COMMIT;
`);
  const submittedRegisterAlertCount = runPsql(`
SELECT count(*) FROM public.attendance_parent_alerts
WHERE school_id='${schoolA}' AND attendance_record_id IN (
  SELECT ar.id FROM public.attendance_records ar
  JOIN public.attendance_sessions s ON s.id=ar.session_id
  WHERE s.school_id='${schoolA}' AND s.attendance_date='2026-05-05'
);
`);
  assert.equal(submittedRegisterAlertCount.split("\n").at(-1),"1",
    "Submitting a previously saved draft must queue one parent alert");
const visibleParentAlerts = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT count(*) FROM public.get_parent_absence_alerts('${schoolA}','2026-05-01','2026-05-31');
COMMIT;
`);
assert.equal(visibleParentAlerts.split("\n").at(-1),"2",
  "An authorised school member can review alerts for both submitted absences");
const directAlertTableAccess = runPsql(`
SELECT has_table_privilege('authenticated','public.attendance_parent_alerts','SELECT')::text;
`);
assert.equal(directAlertTableAccess.split("\n").at(-1),"false",
  "Browser roles cannot read the alert table directly");
runPsql(`
UPDATE public.attendance_records
SET status='present'
WHERE school_id='${schoolA}' AND student_id='${studentA}'
  AND session_id=(SELECT id FROM public.attendance_sessions WHERE school_id='${schoolA}' AND attendance_date='2026-05-03');
`);
const cancelledParentAlert = runPsql(`
SELECT status FROM public.attendance_parent_alerts
WHERE school_id='${schoolA}' AND student_id='${studentA}'
  AND attendance_record_id IN (SELECT ar.id FROM public.attendance_records ar JOIN public.attendance_sessions s ON s.id=ar.session_id WHERE s.attendance_date='2026-05-03');
`);
assert.equal(cancelledParentAlert.split("\n").at(-1),"cancelled",
  "Correcting an absent mark to present should cancel an unsent alert");
runPsql(`
UPDATE public.attendance_records
SET status='absent'
WHERE school_id='${schoolA}' AND student_id='${studentA}'
  AND session_id=(SELECT id FROM public.attendance_sessions WHERE school_id='${schoolA}' AND attendance_date='2026-05-03');
`);
const restoredParentAlert = runPsql(`
SELECT count(*)::text || ':' || min(status)
FROM public.attendance_parent_alerts
WHERE school_id='${schoolA}' AND student_id='${studentA}'
  AND attendance_record_id IN (SELECT ar.id FROM public.attendance_records ar JOIN public.attendance_sessions s ON s.id=ar.session_id WHERE s.attendance_date='2026-05-03');
`);

assert.equal(restoredParentAlert.split("\n").at(-1),"1:pending_review",
  "Re-marking a corrected student absent should restore one pending alert without duplicates");
runPsql(`
UPDATE public.attendance_records SET status='present'
WHERE school_id='${schoolA}' AND student_id='${studentA}'
  AND session_id=(SELECT id FROM public.attendance_sessions
    WHERE school_id='${schoolA}' AND attendance_date='2026-05-03');
UPDATE public.guardians SET phone=null WHERE id='${guardianA}' AND school_id='${schoolA}';
UPDATE public.attendance_records SET status='absent'
WHERE school_id='${schoolA}' AND student_id='${studentA}'
  AND session_id=(SELECT id FROM public.attendance_sessions
    WHERE school_id='${schoolA}' AND attendance_date='2026-05-03');
`);
const missingSmsContact = runPsql(`
SELECT count(*)::text || ':' || min(status)
FROM public.attendance_parent_alerts
WHERE school_id='${schoolA}' AND student_id='${studentA}' AND channel='unavailable'
  AND attendance_record_id IN (SELECT ar.id FROM public.attendance_records ar JOIN public.attendance_sessions s ON s.id=ar.session_id WHERE s.attendance_date='2026-05-03');
`);
assert.equal(missingSmsContact.split("\n").at(-1),"1:missing_contact",
  "Parent alerts must not queue SMS without a consented, usable phone number");


  const staffRegisterCount = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT count(*) FROM public.get_staff_attendance_register('${schoolA}','2026-05-04');
COMMIT;
`);
assert.equal(staffRegisterCount.split("\n").at(-1),"2",
  "Only active teachers and staff should appear in the staff attendance register");
runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_staff_attendance_register(
  '${schoolA}','2026-05-04',
  (SELECT jsonb_agg(jsonb_build_object('membership_id',m.membership_id,'status','present','remarks',null))
   FROM public.get_staff_attendance_register('${schoolA}','2026-05-04') m),
  true
);
COMMIT;
`);
const savedStaffAttendance = runPsql(`
SELECT s.status || ':' || count(*)::text
FROM public.staff_attendance_sessions s
JOIN public.staff_attendance_records r ON r.session_id=s.id
WHERE s.school_id='${schoolA}' AND s.attendance_date='2026-05-04'
GROUP BY s.status;
`);
assert.equal(savedStaffAttendance.split("\n").at(-1),"submitted:2",
  "Staff attendance must save a complete submitted register");
runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT count(*) FROM public.get_staff_attendance_register('${schoolA}','2026-05-04');
COMMIT;
`,true);
const draftInvoiceId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT public.create_fee_invoice_draft('${schoolA}', '${studentA}', '${yearA}', '2026-12-31', 'Draft invoice test',
  '[{"description":"Tuition fees","quantity":1,"unitAmount":125000}]'::jsonb)->>'invoice_id';
COMMIT;
`).split("\n").at(-1);
  assert.ok(draftInvoiceId, "Draft invoice RPC should return an invoice identifier");
  assert.match(draftInvoiceId, /^[0-9a-f-]{36}$/i, "Draft invoice RPC should return a valid invoice identifier");

  const draftInvoiceState = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT i.status || ':' || count(l.id)::text || ':' || sum(l.line_total)::text
FROM public.student_invoices i JOIN public.student_invoice_lines l
  ON l.school_id=i.school_id AND l.invoice_id=i.id
WHERE i.id='${draftInvoiceId}' AND i.school_id='${schoolA}' GROUP BY i.status;
COMMIT;
`);
  assert.equal(draftInvoiceState.split("\n").at(-1), "draft:1:125000.00",
    "Draft invoice and all line items must be created atomically in the requested school");

  runPsql(`
INSERT INTO public.fee_categories(id,school_id,code,name,created_by)
VALUES ('66000000-0000-4000-8000-000000000001','${schoolA}','TUI-S1','Tuition fees','${userA}');
INSERT INTO public.fee_structures(
  id,school_id,academic_year_id,class_id,category_id,name,amount,created_by
) VALUES (
  '67000000-0000-4000-8000-000000000001','${schoolA}','${yearA}','${classA}',
  '66000000-0000-4000-8000-000000000001','Standard 1 tuition',125000,'${userA}'
);
`);
  const classFeeInvoiceId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT (public.create_fee_invoice_draft(
  '${schoolA}','${studentA}','${yearA}',null,'Class fee invoice',
  '[{"description":"Standard 1 tuition","quantity":1,"unitAmount":125000,"categoryId":"66000000-0000-4000-8000-000000000001","feeStructureId":"67000000-0000-4000-8000-000000000001"}]'::jsonb
)->>'invoice_id');
COMMIT;
`).split("\n").at(-1);
  assert.match(classFeeInvoiceId ?? "", /^[0-9a-f-]{36}$/i,
    "A class-specific fee structure can be invoiced for a student actively enrolled in that class");

  runPsql(`
INSERT INTO public.school_classes(id,school_id,academic_year_id,name)
VALUES ('68000000-0000-4000-8000-000000000001','${schoolA}','${yearA}','Standard 2');
INSERT INTO public.fee_structures(
  id,school_id,academic_year_id,class_id,category_id,name,amount,created_by
) VALUES (
  '69000000-0000-4000-8000-000000000001','${schoolA}','${yearA}',
  '68000000-0000-4000-8000-000000000001','66000000-0000-4000-8000-000000000001',
  'Standard 2 tuition',125000,'${userA}'
);
`);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.create_fee_invoice_draft(
  '${schoolA}','${studentA}','${yearA}',null,'Wrong class fee invoice',
  '[{"description":"Standard 2 tuition","quantity":1,"unitAmount":125000,"categoryId":"66000000-0000-4000-8000-000000000001","feeStructureId":"69000000-0000-4000-8000-000000000001"}]'::jsonb
);
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT public.create_fee_invoice_draft('${schoolA}', '${studentB}', '${yearA}', null, '',
  '[{"description":"Cross-school attempt","quantity":1,"unitAmount":100}]'::jsonb);
COMMIT;
`, true);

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

  // Finance records are seeded by the disposable test owner; staff mutations use checked RPCs.
  runPsql(`
INSERT INTO public.fee_categories (id, school_id, code, name, created_by)
VALUES ('${categoryA}', '${schoolA}', 'TUITION', 'Tuition', '${userA}');
INSERT INTO public.fee_structures (
  school_id, academic_year_id, class_id, category_id, name, amount, created_by
) VALUES (
  '${schoolA}', '${yearA}', '${classA}', '${categoryA}', 'Annual tuition', 50000, '${userA}'
);
INSERT INTO public.student_invoices (
  id, school_id, student_id, academic_year_id, invoice_number, due_date, created_by
) VALUES (
  '${invoiceA}', '${schoolA}', '${studentA}', '${yearA}', 'INV-2026-001', '2026-06-30', '${userA}'
);
INSERT INTO public.student_invoice_lines (
  school_id, invoice_id, category_id, description, quantity, unit_amount
) VALUES (
  '${schoolA}', '${invoiceA}', '${categoryA}', 'Annual tuition', 1, 50000
);
INSERT INTO public.student_fee_adjustments (
  id, school_id, invoice_id, adjustment_type, amount, reason, created_by
) VALUES (
  '${adjustmentA}', '${schoolA}', '${invoiceA}', 'scholarship', 5000, 'Approved merit scholarship', '${userA}'
);
`);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT public.review_fee_adjustment('${schoolA}', '${adjustmentA}', 'approved', 'Verified by finance');
SELECT public.issue_fee_invoice('${schoolA}', '${invoiceA}');
SELECT public.record_fee_payment(
  '${schoolA}', '${invoiceA}', 20000, 'cash', 'CASH-001', 'Parent A', '2026-05-01T10:00:00Z', 'First instalment'
);
COMMIT;
`);

  const financeWriteGrants = runPsql(`
SELECT has_table_privilege('authenticated','public.fee_categories','INSERT')::text || ':'
  || has_table_privilege('authenticated','public.fee_structures','INSERT')::text || ':'
  || has_table_privilege('authenticated','public.student_invoices','INSERT')::text || ':'
  || has_table_privilege('authenticated','public.student_invoice_lines','INSERT')::text || ':'
  || has_table_privilege('authenticated','public.student_fee_adjustments','INSERT')::text;
`);
  assert.equal(financeWriteGrants.split("\n").at(-1), "false:false:false:false:false",
    "Browser roles must use finance RPCs rather than direct finance-table writes");

  runPsql(`
INSERT INTO public.fee_structures (
  school_id, academic_year_id, category_id, name, amount, currency_code, created_by
) VALUES (
  '${schoolA}', '${yearA}', '${categoryA}', 'Wrong currency', 100, 'USD', '${userA}'
);
`, true);

  runPsql(`
UPDATE public.schools SET currency_code='USD' WHERE id='${schoolA}';
`, true);

  const partialBalance = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authFinanceReader}', true);
SELECT invoice_total || ':' || paid_total || ':' || outstanding_balance
FROM public.student_invoice_balances WHERE invoice_id = '${invoiceA}';
COMMIT;
`);
  assert.equal(partialBalance.split("\n").at(-1), "45000.00:20000.00:25000.00",
    "The invoice balance must reflect approved scholarships and confirmed partial payments");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT public.record_fee_payment(
  '${schoolA}', '${invoiceA}', 25000, 'bank_transfer', 'BANK-002', 'Parent A', '2026-05-02T10:00:00Z', ''
);
COMMIT;
`);

  const settledBalance = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authFinanceReader}', true);
SELECT invoice_total || ':' || paid_total || ':' || outstanding_balance
FROM public.student_invoice_balances WHERE invoice_id = '${invoiceA}';
COMMIT;
`);
  assert.equal(settledBalance.split("\n").at(-1), "45000.00:45000.00:0.00",
    "The balance must reach zero after the remaining instalment is recorded");

  const parentFeeSnapshot = runPsql(`
SELECT
  (private.parent_finance_snapshot('${schoolA}','${studentA}')->>'outstanding')
  || ':' || (private.parent_finance_snapshot('${schoolA}','${studentA}')->>'totalPaid')
  || ':' || jsonb_array_length(private.parent_finance_snapshot('${schoolA}','${studentA}')->'payments')::text;
`);
  assert.equal(parentFeeSnapshot.split("\n").at(-1), "0.00:45000.00:2",
    "The parent read model must expose only issued fee balances and confirmed receipt allocations");
  const helperExposure = runPsql(`
SELECT has_function_privilege('authenticated', 'private.parent_finance_snapshot(uuid,uuid)', 'EXECUTE');
`);
  assert.equal(helperExposure.split("\n").at(-1), "f",
    "The internal parent fee snapshot must not be directly callable by browser roles");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT public.record_fee_payment('${schoolA}', '${invoiceA}', 1, 'cash', '', '', now(), '');
COMMIT;
`, true);

  runPsql(`
INSERT INTO public.student_invoice_lines (
  school_id, invoice_id, description, quantity, unit_amount
) VALUES ('${schoolA}', '${invoiceA}', 'Late change', 1, 100);
`, true);

  const schoolBInvoices = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authB}', true);
SELECT count(*) FROM public.student_invoices;
COMMIT;
`);
  assert.equal(schoolBInvoices.split("\n").at(-1), "0",
    "School B must not see School A invoices");

  const teacherInvoices = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authTeacher}', true);
SELECT count(*) FROM public.student_invoices;
COMMIT;
`);
  assert.equal(teacherInvoices.split("\n").at(-1), "0",
    "Teachers without finance permission must not see invoices");

  const financeReaderInvoices = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authFinanceReader}', true);
SELECT count(*) FROM public.student_invoices;
COMMIT;
`);
  assert.equal(financeReaderInvoices.split("\n").at(-1), "3",
    "Finance-read staff can view their school's invoice records");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authFinanceReader}', true);
INSERT INTO public.fee_categories (school_id, code, name, created_by)
VALUES ('${schoolA}', 'DENIED', 'Denied category', '${financeReaderUser}');
COMMIT;
`, true);

  const noticeTableGrant = runPsql(`
SELECT has_table_privilege('authenticated','public.school_notices','SELECT')::text
  || ':' || has_table_privilege('authenticated','public.school_notices','INSERT')::text;
`);
  assert.equal(noticeTableGrant.split("\n").at(-1), "false:false",
    "Browser roles must use the notice RPCs rather than direct table access");

  const createdNotice = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_notice(
  '${schoolA}',null,'Term examination arrangements',
  'The examination timetable is available from the academic office.',
  'academic','all_school','draft',false
);
COMMIT;
`);
  const noticeId = createdNotice.split("\n").at(-1);
  assert.match(noticeId ?? "", /^[0-9a-f-]{36}$/i, "An authorised owner can save a notice draft");

  const teacherCanReadNotices = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT count(*) FROM public.get_school_notices('${schoolA}','all',null,null,100);
COMMIT;
`);
  assert.equal(teacherCanReadNotices.split("\n").at(-1), "0",
    "Read-only teachers must not see unpublished notice drafts");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.save_school_notice(
  '${schoolA}',null,'Unauthorised notice',
  'This write should be rejected by the notices permission check.',
  'academic','all_school','published',false
);
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT count(*) FROM public.get_school_notices('${schoolA}','all',null,null,100);
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_notice(
  '${schoolA}','${noticeId}','Term examination arrangements',
  'The examination timetable is available from the academic office.',
  'academic','all_school','published',true
);
COMMIT;
`);
  const publishedNotice = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT notice_status || ':' || pinned::text
FROM public.get_school_notices('${schoolA}','published',null,null,100)
WHERE notice_id='${noticeId}';
COMMIT;
`);
  assert.equal(publishedNotice.split("\n").at(-1), "published:true",
    "An authorised editor can publish and pin a notice");

  const teacherPublishedNotice = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT count(*) FROM public.get_school_notices('${schoolA}','published',null,null,100);
COMMIT;
`);
  assert.equal(teacherPublishedNotice.split("\n").at(-1), "1",
    "Read-only teachers can view published notices");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_notice(
  '${schoolA}','${noticeId}','Term examination arrangements',
  'The examination timetable is available from the academic office.',
  'academic','all_school','archived',false
);
COMMIT;
`);
  const archivedNotice = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT notice_status || ':' || (archived_at IS NOT NULL)::text
FROM public.get_school_notices('${schoolA}','archived',null,null,100)
WHERE notice_id='${noticeId}';
COMMIT;
`);
  assert.equal(archivedNotice.split("\n").at(-1), "archived:true",
    "Archiving a notice records its archived state and timestamp");

  const settingsTableGrant = runPsql(`
SELECT has_table_privilege('authenticated','public.schools','UPDATE')::text;
`);
  assert.equal(settingsTableGrant.split("\n").at(-1), "false",
    "School settings must be changed through owner-checked RPCs, not direct table writes");

  runPsql(`
UPDATE public.school_memberships SET role='school_owner'
WHERE school_id='${schoolB}' AND user_id='${userB}';
`);
  const ownerSettings = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT school_name || ':' || school_type || ':' || array_to_string(education_levels,',')
FROM public.get_school_settings('${schoolB}');
COMMIT;
`);
  assert.equal(ownerSettings.split("\n").at(-1), "School B:other:primary",
    "Only the school owner can read school-wide settings");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT public.update_school_settings(
  '${schoolB}','School B Community School','community',
  ARRAY['primary','secondary'],'REG-001','+265 888 000 222',
  'office@school-b.test','https://school-b.test','Ntcheu','Area 1'
);
COMMIT;
`);
  const updatedSettings = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT school_name || ':' || school_type || ':' || array_to_string(education_levels,',')
  || ':' || currency_code || ':' || district
FROM public.get_school_settings('${schoolB}');
COMMIT;
`);
  assert.equal(updatedSettings.split("\n").at(-1), "School B Community School:community:primary,secondary:MWK:Ntcheu",
    "School owner can update profile fields while configured currency remains unchanged");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.get_school_settings('${schoolA}');
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT public.update_school_settings(
  '${schoolB}','Invalid website','community',ARRAY['primary'],
  null,null,null,'ftp://school-b.test',null,null
);
COMMIT;
`, true);

  const subjectTableGrants = runPsql(`
SELECT has_table_privilege('authenticated','public.school_subjects','SELECT')::text
  || ':' || has_table_privilege('authenticated','public.school_class_subjects','INSERT')::text;
`);
  assert.equal(subjectTableGrants.split("\n").at(-1), "false:false",
    "Subject records must be accessed through permission-checked RPCs");

  const subjectIdResult = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_subject(
  '${schoolA}',null,'ENG','English Language','Core language subject','active'
);
COMMIT;
`);
  const subjectId = subjectIdResult.split("\n").at(-1);
  assert.match(subjectId ?? "", /^[0-9a-f-]{36}$/i,
    "An authorised academic editor can create a school subject");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.set_school_class_subject('${schoolA}','${yearA}','${classA}','${subjectId}',true);
COMMIT;
`);
  const classSubject = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT class_name || ':' || subject_code || ':' || subject_name
FROM public.get_school_class_subjects('${schoolA}','${yearA}');
COMMIT;
`);
  assert.equal(classSubject.split("\n").at(-1), "Standard 1:ENG:English Language",
    "An assigned subject is visible on its class and academic year");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_subject(
  '${schoolA}',null,'eng','Duplicate English','Duplicate code','active'
);
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT count(*) FROM public.get_school_subjects('${schoolA}');
COMMIT;
`, true);

  const assessmentTableGrants = runPsql(`
SELECT has_table_privilege('authenticated','public.school_assessments','SELECT')::text
  || ':' || has_table_privilege('authenticated','public.school_assessment_scores','INSERT')::text;
`);
  assert.equal(assessmentTableGrants.split("\n").at(-1), "false:false",
    "Assessment and result records must be accessed through permission-checked RPCs");

  const assessmentId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment(
  '${schoolA}',null,'${yearA}','${termA}','${classA}','${subjectId}',
  'Term 1 English Test','test','2026-05-15',100
);
COMMIT;
`).split("\n").at(-1);
  assert.match(assessmentId ?? "", /^[0-9a-f-]{36}$/i,
    "An academic editor can create an assessment for an assigned class subject");

  const assessmentRoster = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT student_name FROM public.get_school_assessment_register('${schoolA}','${assessmentId}');
COMMIT;
`);
  assert.equal(assessmentRoster.split("\n").at(-1), "Student A",
    "Assessment register loads active students enrolled in the selected class and year");

  const scorePayload = `jsonb_build_array(jsonb_build_object(
    'student_id','${studentA}'::uuid,'score_status','scored','marks',75,'remarks','Good progress'
  ))`;
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment_scores('${schoolA}','${assessmentId}',${scorePayload},false);
COMMIT;
`);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment_scores('${schoolA}','${assessmentId}',${scorePayload},true);
COMMIT;
`);
  const publishedAssessment = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT assessment_status || ':' || score_count::text || ':' || roster_count::text
FROM public.get_school_assessments('${schoolA}','${yearA}',null,'${classA}')
WHERE assessment_id='${assessmentId}';
COMMIT;
`);
  assert.equal(publishedAssessment.split("\n").at(-1), "published:1:1",
    "Results can be published only after every active student has a result");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment_scores('${schoolA}','${assessmentId}',${scorePayload},false);
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.reopen_school_assessment('${schoolA}','${assessmentId}');
COMMIT;
`);
  const revisedPayload = `jsonb_build_array(jsonb_build_object(
    'student_id','${studentA}'::uuid,'score_status','scored','marks',80,'remarks','Rechecked'
  ))`;
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment_scores('${schoolA}','${assessmentId}',${revisedPayload},true);
COMMIT;
`);
  const revisedResult = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT marks::text FROM public.get_school_assessment_register('${schoolA}','${assessmentId}');
COMMIT;
`);
  assert.equal(revisedResult.split("\n").at(-1), "80.00",
    "Reopened results can be corrected and published with an audit trail");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_grade_band('${schoolA}',null,'A','Excellent',80,100,1,'Top performance');
COMMIT;
`);
  const gradeBandList = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT grade_code || ':' || min_percentage::text || ':' || max_percentage::text
FROM public.get_school_grade_bands('${schoolA}');
COMMIT;
`);
  assert.equal(gradeBandList.split("\n").at(-1), "A:80.00:100.00",
    "School grading bands can be configured and read by academic staff");
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_grade_band('${schoolA}',null,'B','Very good',75,85,2,'Overlaps A');
COMMIT;
`, true);

  runPsql(`
UPDATE public.students SET student_id_number='STU-001' WHERE id='${studentA}';
INSERT INTO public.guardians(id,school_id,full_name) VALUES ('63000000-0000-4000-8000-000000000001','${schoolA}','Guardian A');
INSERT INTO public.student_guardians(school_id,student_id,guardian_id,relationship)
VALUES ('${schoolA}','${studentA}','63000000-0000-4000-8000-000000000001','Parent');
INSERT INTO public.parent_access_codes(id,school_id,student_id,guardian_id,code_hash,status)
VALUES ('64000000-0000-4000-8000-000000000001','${schoolA}','${studentA}',
  '63000000-0000-4000-8000-000000000001','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb','active');
INSERT INTO public.parent_portal_sessions(
  id,access_code_id,school_id,student_id,guardian_id,token_hash,expires_at
) VALUES (
  '65000000-0000-4000-8000-000000000001','64000000-0000-4000-8000-000000000001',
  '${schoolA}','${studentA}','63000000-0000-4000-8000-000000000001',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',now()+interval '1 hour'
);
`);
  runPsql(`
INSERT INTO public.school_notices(
  id,school_id,title,body,category,audience,status,pinned,created_by,updated_by,published_at
) VALUES
  ('77000000-0000-4000-8000-000000000001','${schoolA}','School closure notice',
   'The school will be closed for the public holiday.','administration','all_school','published',false,'${userA}','${userA}',now()),
  ('77000000-0000-4000-8000-000000000002','${schoolA}','Parents meeting',
   'Parents are invited to the end of term meeting.','events','parents_guardians','published',true,'${userA}','${userA}',now()),
  ('77000000-0000-4000-8000-000000000003','${schoolA}','Student club notice',
   'Students should register for clubs this week.','events','students','published',false,'${userA}','${userA}',now()),
  ('77000000-0000-4000-8000-000000000004','${schoolA}','Draft parent notice',
   'This notice is still being prepared for parents.','administration','parents_guardians','draft',false,'${userA}','${userA}',null);
`);
  runPsql(`
INSERT INTO public.student_invoices(
  id,school_id,student_id,academic_year_id,invoice_number,issue_date,due_date,
  status,currency_code,notes,created_by,issued_by,issued_at
) VALUES (
  '71000000-0000-4000-8000-000000000001','${schoolA}','${studentA}','${yearA}',
  'PARENT-INV-001','2026-05-01','2026-05-31','draft','MWK','Term fees',
  '${userA}',null,null
);
INSERT INTO public.student_invoice_lines(
  id,school_id,invoice_id,description,quantity,unit_amount
) VALUES (
  '72000000-0000-4000-8000-000000000001','${schoolA}',
  '71000000-0000-4000-8000-000000000001','Tuition fees',1,100000
);
UPDATE public.student_invoices
SET status='issued',issued_by='${userA}',issued_at=now()
WHERE id='71000000-0000-4000-8000-000000000001';
INSERT INTO public.student_fee_adjustments(
  id,school_id,invoice_id,adjustment_type,amount,reason,status,
  created_by,reviewed_by,reviewed_at
) VALUES (
  '76000000-0000-4000-8000-000000000001','${schoolA}',
  '71000000-0000-4000-8000-000000000001','discount',5000,'Approved bursary discount',
  'approved','${userA}','${userA}',now()
);
INSERT INTO public.fee_payments(
  id,school_id,receipt_number,amount,currency_code,payment_method,status,
  payer_name,reference,notes,paid_at,recorded_by
) VALUES (
  '74000000-0000-4000-8000-000000000001','${schoolA}','PARENT-RCP-001',
  25000,'MWK','mobile_money','confirmed','Guardian A','TX-001','Term payment',
  '2026-05-10T10:00:00Z','${userA}'
);
INSERT INTO public.fee_payment_allocations(
  id,school_id,payment_id,invoice_id,amount
) VALUES (
  '75000000-0000-4000-8000-000000000001','${schoolA}',
  '74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001',25000
);
`);

  const parentPortalSessionText = runPsql(`
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.get_parent_portal_session('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
COMMIT;
`);
  const parentPortalSession = JSON.parse(parentPortalSessionText.split("\n").at(-1) ?? "null");
  assert.equal(parentPortalSession.notices.length, 2,
    "The parent portal returns only published all-school and parent/guardian notices");
  assert.deepEqual(parentPortalSession.notices.map((notice: { title: string }) => notice.title).sort(),
    ["Parents meeting", "School closure notice"],
    "Student-only and draft notices are not exposed to parent sessions");
  assert.equal(parentPortalSession.resultsAvailable, true,
    "The verified parent portal identifies published results as an available feature");
  assert.equal(parentPortalSession.results.length, 1,
    "The parent portal returns only published assessments for the linked student");
  assert.equal(parentPortalSession.results[0].subjects[0].score, 80,
    "The parent portal displays the published percentage, not raw marks");
  assert.equal(parentPortalSession.results[0].subjects[0].grade, "A",
    "The parent portal applies the school's configured grading band");
  assert.equal(parentPortalSession.results[0].subjects[0].remark, "Rechecked",
    "The parent portal includes the published teacher remark");
  assert.equal(parentPortalSession.fees.available, true,
    "The verified parent portal exposes the linked student's finance summary");
  assert.equal(parentPortalSession.fees.currency, "MWK",
    "Parent fee totals use the school's configured currency");
  const expectedParentFinance = runPsql(`
SELECT coalesce(sum(invoice_total),0)::text || ':' ||
       coalesce(sum(paid_total),0)::text || ':' ||
       coalesce(sum(greatest(outstanding_balance,0)),0)::text
FROM public.student_invoice_balances
WHERE school_id='${schoolA}' AND student_id='${studentA}' AND status='issued';
`).split("\n").at(-1)?.split(":").map(Number) ?? [];
  assert.equal(parentPortalSession.fees.totalBilled, expectedParentFinance[0],
    "Parent fee totals match the issued invoice ledger, including approved adjustments");
  assert.equal(parentPortalSession.fees.totalPaid, expectedParentFinance[1],
    "Parent fee totals include confirmed allocated payments only");
  assert.equal(parentPortalSession.fees.outstanding, expectedParentFinance[2],
    "Parent portal outstanding balance is calculated from issued invoices");
  const parentInvoice = parentPortalSession.fees.invoices.find((invoice: { invoiceNumber: string }) => invoice.invoiceNumber === "PARENT-INV-001");
  assert.ok(parentInvoice, "Parents can see their linked student's issued invoice history");
  assert.equal(parentInvoice.total, 95000,
    "The invoice history includes the approved discount in the invoice total");
  assert.equal(parentInvoice.paid, 25000,
    "The invoice history includes confirmed allocated payments");
  assert.equal(parentInvoice.outstanding, 70000,
    "The invoice history calculates the remaining balance");
  assert.ok(parentPortalSession.fees.payments.some((payment: { receiptNumber: string }) => payment.receiptNumber === "PARENT-RCP-001"),
    "Parents can see confirmed payment receipt history");

  const parentLastSeen = runPsql(`
SELECT (last_seen_at IS NOT NULL)::text FROM public.parent_portal_sessions
WHERE token_hash='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
`);
  assert.equal(parentLastSeen.split("\n").at(-1), "true",
    "Reading the verified parent session updates its last-seen timestamp");

  runPsql(`
UPDATE public.parent_portal_sessions SET revoked_at=now()
WHERE token_hash='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
`);
  const revokedParentSession = runPsql(`
SELECT public.get_parent_portal_session('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') IS NULL;
`);
  assert.equal(revokedParentSession.split("\n").at(-1), "t",
    "Revoked parent sessions cannot read published results");


  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT count(*) FROM public.get_school_assessment_register('${schoolB}','${assessmentId}');
COMMIT;
`, true);

  const incompleteAssessmentId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment(
  '${schoolA}',null,'${yearA}','${termA}','${classA}','${subjectId}',
  'Incomplete English Test','test','2026-05-20',50
);
COMMIT;
`).split("\n").at(-1);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment_scores('${schoolA}','${incompleteAssessmentId}','[]'::jsonb,true);
COMMIT;
`, true);

  const pendingScorePayload = `jsonb_build_array(jsonb_build_object(
    'student_id','${studentA}'::uuid,'score_status','pending','marks',null
  ))`;
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment_scores('${schoolA}','${incompleteAssessmentId}',${pendingScorePayload},true);
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment(
  '${schoolA}',null,'${yearA}','${termA}','${classA}','${subjectId}',
  'Out of term','test','2026-07-01',50
);
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_subject(
  '${schoolA}','${subjectId}','ENG','English Language','Core language subject','archived'
);
COMMIT;
`);
  const archivedSubject = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT subject_status || ':' || assignment_count::text
FROM public.get_school_subjects('${schoolA}')
WHERE subject_id='${subjectId}';
COMMIT;
`);
  assert.equal(archivedSubject.split("\n").at(-1), "archived:1",
    "Archiving a subject preserves historical class assignments");

  const staffTableGrants = runPsql(`
SELECT has_table_privilege('authenticated','public.school_staff_profiles','SELECT')::text
  || ':' || has_table_privilege('authenticated','public.school_staff_leave_requests','INSERT')::text;
`);
  assert.equal(staffTableGrants.split("\n").at(-1), "false:false",
    "Staff HR records must be accessed through permission-checked RPCs");

  const teacherMembership = runPsql(`
SELECT id FROM public.school_memberships
WHERE school_id='${schoolA}' AND user_id='${teacherUser}';
`).split("\n").at(-1);
  assert.match(teacherMembership ?? "", /^[0-9a-f-]{36}$/i);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_staff_profile(
  '${schoolA}','${teacherMembership}','T-001','Mathematics Teacher',
  'Mathematics','full_time','active','2025-01-01',null
);
COMMIT;
`);
  const staffDirectoryEntry = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT full_name || ':' || member_role || ':' || employee_number || ':' || job_title
FROM public.get_school_staff_directory('${schoolA}')
WHERE membership_id='${teacherMembership}';
COMMIT;
`);
  assert.equal(staffDirectoryEntry.split("\n").at(-1), "Teacher:teacher:T-001:Mathematics Teacher",
    "Staff members can view the school staff directory and their profile details");

  const staffDocumentId = "88000000-0000-4000-8000-000000000001";
  const staffDocumentPath = `${schoolA}/${teacherMembership}/${staffDocumentId}.pdf`;
  const documentTableGrants = runPsql(`
SELECT has_table_privilege('authenticated','public.school_staff_documents','SELECT')::text
  || ':' || has_table_privilege('authenticated','public.school_staff_documents','INSERT')::text;
`);
  assert.equal(documentTableGrants.split("\n").at(-1), "false:false",
    "Staff document metadata must be accessed only through permission-checked RPCs");
  const privateBucket = runPsql(`
SELECT public::text || ':' || file_size_limit::text
FROM storage.buckets WHERE id='staff-hr-documents';
`);
  assert.equal(privateBucket.split("\n").at(-1), "false:10485760",
    "Staff HR documents must use a private bucket with a 10 MB upload limit");
  const storageRls = runPsql(`
SELECT relrowsecurity::text FROM pg_class WHERE oid='storage.objects'::regclass;
`);
  assert.equal(storageRls.split("\n").at(-1), "true",
    "Storage object access must remain protected by row-level security");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
INSERT INTO storage.objects(bucket_id,name)
VALUES ('staff-hr-documents','${staffDocumentPath}');
SELECT public.register_school_staff_document(
  '${staffDocumentId}','${schoolA}','${teacherMembership}',
  'Teacher employment contract.pdf','contract','application/pdf',12345,'${staffDocumentPath}'
);
COMMIT;
`);
  const registeredStaffDocument = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT document_name || ':' || document_type || ':' || file_size::text
FROM public.get_school_staff_documents('${schoolA}','${teacherMembership}')
WHERE document_id='${staffDocumentId}';
COMMIT;
`);
  assert.equal(registeredStaffDocument.split("\n").at(-1), "Teacher employment contract.pdf:contract:12345",
    "School management can register and list a staff member's private HR document");

  const teacherStorageVisibility = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT count(*) FROM storage.objects
WHERE bucket_id='staff-hr-documents' AND name='${staffDocumentPath}';
COMMIT;
`);
  assert.equal(teacherStorageVisibility.split("\n").at(-1), "0",
    "Staff without management permission cannot read private HR document objects");
  const otherSchoolStorageVisibility = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT count(*) FROM storage.objects
WHERE bucket_id='staff-hr-documents' AND name='${staffDocumentPath}';
COMMIT;
`);
  assert.equal(otherSchoolStorageVisibility.split("\n").at(-1), "0",
    "Managers from another school cannot read this school's private HR document objects");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT count(*) FROM public.get_school_staff_documents('${schoolA}','${teacherMembership}');
COMMIT;
`, true);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
INSERT INTO storage.objects(bucket_id,name)
VALUES ('staff-hr-documents','${schoolA}/${teacherMembership}/88000000-0000-4000-8000-000000000002.pdf');
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT count(*) FROM public.get_school_staff_documents('${schoolA}','${teacherMembership}');
COMMIT;
`, true);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
INSERT INTO storage.objects(bucket_id,name)
VALUES ('staff-hr-documents','${schoolA}/${teacherMembership}/88000000-0000-4000-8000-000000000003.pdf');
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.delete_school_staff_document('${schoolA}','${staffDocumentId}');
DELETE FROM storage.objects WHERE bucket_id='staff-hr-documents' AND name='${staffDocumentPath}';
COMMIT;
`);
  const removedStaffDocument = runPsql(`
SELECT
  (SELECT count(*) FROM public.school_staff_documents WHERE id='${staffDocumentId}')::text
  || ':' ||
  (SELECT count(*) FROM storage.objects WHERE bucket_id='staff-hr-documents' AND name='${staffDocumentPath}')::text;
`);
  assert.equal(removedStaffDocument.split("\n").at(-1), "0:0",
    "Deleting a staff HR document removes its metadata and private storage object");

  const leaveRequestIdResult = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.submit_staff_leave_request(
  '${schoolA}','sick','2026-06-01','2026-06-03','Medical appointment and recovery'
);
COMMIT;
`);
  const leaveRequestId = leaveRequestIdResult.split("\n").at(-1);
  assert.match(leaveRequestId ?? "", /^[0-9a-f-]{36}$/i,
    "An active teacher can submit a leave request");

  const managerLeaveQueue = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT count(*) FROM public.get_school_staff_leave_requests('${schoolA}');
COMMIT;
`);
  assert.equal(managerLeaveQueue.split("\n").at(-1), "1",
    "School administrators can review their school's leave queue");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT count(*) FROM public.get_school_staff_leave_requests('${schoolA}');
COMMIT;
`, true);

  const ownLeaveRequest = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT request_status || ':' || leave_type
FROM public.get_my_staff_leave_requests('${schoolA}')
WHERE request_id='${leaveRequestId}';
COMMIT;
`);
  assert.equal(ownLeaveRequest.split("\n").at(-1), "pending:sick",
    "Staff can view the status of their own leave request");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.review_staff_leave_request('${schoolA}','${leaveRequestId}','approved','Approved by administration');
COMMIT;
`);
  const approvedLeave = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT request_status || ':' || (reviewed_at IS NOT NULL)::text
FROM public.get_my_staff_leave_requests('${schoolA}')
WHERE request_id='${leaveRequestId}';
COMMIT;
`);
  assert.equal(approvedLeave.split("\n").at(-1), "approved:true",
    "Managers can approve leave and the decision is visible to the requester");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.submit_staff_leave_request(
  '${schoolA}','annual','2026-06-02','2026-06-04','Overlapping leave request'
);
COMMIT;
`, true);

  const secondLeaveRequestId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.submit_staff_leave_request(
  '${schoolA}','annual','2026-06-05','2026-06-06','Family responsibility'
);
COMMIT;
`).split("\n").at(-1);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.cancel_my_staff_leave_request('${schoolA}','${secondLeaveRequestId}');
COMMIT;
`);
  const cancelledLeave = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT request_status FROM public.get_my_staff_leave_requests('${schoolA}')
WHERE request_id='${secondLeaveRequestId}';
COMMIT;
`);
  assert.equal(cancelledLeave.split("\n").at(-1), "cancelled",
    "Staff can cancel their own pending leave request");

  const managerLeaveId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.submit_staff_leave_request(
  '${schoolA}','annual','2026-07-01','2026-07-02','Personal leave'
);
COMMIT;
`).split("\n").at(-1);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.review_staff_leave_request('${schoolA}','${managerLeaveId}','approved',null);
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
,''),'/') END $;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO authenticated;
GRANT SELECT,INSERT,DELETE ON storage.objects TO authenticated;
GRANT USAGE ON SCHEMA private TO authenticated;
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
  const financeReaderUser = "10000000-0000-4000-8000-000000000004";
  const authA = "11000000-0000-4000-8000-000000000001";
  const authB = "11000000-0000-4000-8000-000000000002";
  const authTeacher = "11000000-0000-4000-8000-000000000003";
  const authFinanceReader = "11000000-0000-4000-8000-000000000004";
  const schoolA = "20000000-0000-4000-8000-000000000001";
  const schoolB = "20000000-0000-4000-8000-000000000002";
  const studentA = "30000000-0000-4000-8000-000000000001";
  const studentB = "30000000-0000-4000-8000-000000000002";
  const guardianA = "40000000-0000-4000-8000-000000000001";
  const yearA = "50000000-0000-4000-8000-000000000001";
  const termA = "51000000-0000-4000-8000-000000000001";
  const classA = "60000000-0000-4000-8000-000000000001";
  const categoryA = "71000000-0000-4000-8000-000000000001";
  const invoiceA = "72000000-0000-4000-8000-000000000001";
  const adjustmentA = "73000000-0000-4000-8000-000000000001";

  resetSchema();
  runPsql(initialMigration);
  runPsql(alignmentMigration);
  runPsql(schoolRecordsMigration);
  runPsql(authMappingMigration);
  runPsql(authReadPoliciesMigration);
  runPsql(runtimeRolePoliciesMigration);
  runPsql(`
CREATE OR REPLACE FUNCTION private.school_role_permissions(p_role text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE p_role
    WHEN 'school_owner' THEN ARRAY['school:read','school:manage','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read']::text[]
    WHEN 'school_admin' THEN ARRAY['school:read','users:manage','students:read','students:write','attendance:read','attendance:write','academics:read','academics:write','finance:read','finance:write','reports:read']::text[]
    WHEN 'school_staff' THEN ARRAY['school:read','students:read','students:write','attendance:read','attendance:write','academics:read','finance:read','reports:read']::text[]
    WHEN 'teacher' THEN ARRAY['school:read','students:read','attendance:read','attendance:write','academics:read','academics:write']::text[]
    ELSE ARRAY[]::text[]
  END
$$;
CREATE OR REPLACE FUNCTION private.has_school_permission(p_school_id uuid, p_permission text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.school_memberships m
    JOIN public.schools s ON s.id=m.school_id AND s.status='active'
    JOIN public.users u ON u.id=m.user_id AND u.status='active'
    WHERE m.school_id=p_school_id AND m.status='active'
      AND u.auth_user_id=auth.uid()
      AND p_permission = ANY(private.school_role_permissions(m.role))
  )
$$;
GRANT EXECUTE ON FUNCTION private.has_school_permission(uuid,text) TO authenticated;
`);
  runPsql(financeMigration);
  runPsql(financeInvoiceDraftMigration);
  runPsql(financeWriteRpcOnlyMigration);
  runPsql(financeFeeSetupMigration);
  runPsql(attendanceMigration);
  runPsql(attendanceReportingMigration);
  runPsql(attendanceParentAlertsMigration);
  runPsql(staffAttendanceMigration);
  runPsql(schoolNoticesMigration);
  // The focused migration harness omits the onboarding and permanent school-code
  // migrations, so mirror their school profile columns before testing settings RPCs.
  runPsql(`
ALTER TABLE public.schools
  ADD COLUMN school_number text,
  ADD COLUMN school_type text NOT NULL DEFAULT 'other',
  ADD COLUMN education_levels text[] NOT NULL DEFAULT ARRAY['primary']::text[],
  ADD COLUMN registration_number text,
  ADD COLUMN phone text,
  ADD COLUMN email text,
  ADD COLUMN website text,
  ADD COLUMN district text,
  ADD COLUMN physical_address text;
`);
  runPsql(schoolSettingsMigration);
  runPsql(schoolSubjectsMigration);
  runPsql(staffHrMigration);
  // The focused harness does not run the permanent student-ID migration.
  runPsql(`ALTER TABLE public.students ADD COLUMN student_id_number text;`);
  runPsql(assessmentsMigration);
  runPsql(gradingScalesMigration);
  // The focused test schema does not run the full parent-access migration.
  runPsql(`
CREATE TABLE public.parent_access_codes (
  id uuid primary key, school_id uuid not null, student_id uuid not null,
  guardian_id uuid not null, code_hash text not null, status text not null, revoked_at timestamptz
);
CREATE TABLE public.parent_portal_sessions (
  id uuid primary key, access_code_id uuid not null, school_id uuid not null,
  student_id uuid not null, guardian_id uuid not null, token_hash text not null,
  expires_at timestamptz not null, last_seen_at timestamptz, revoked_at timestamptz
);
`);
  runPsql(parentResultsMigration);
  runPsql(guardianManagementMigration);
  const guardianRpcSecurity = runPsql(`
SELECT n.nspname || ':' || p.prosecdef::text
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE p.oid='public.save_student_guardians(uuid,uuid,jsonb)'::regprocedure;
`).split("\n").at(-1);
  assert.equal(guardianRpcSecurity, "public:false", "Public guardian RPC must be invoker-only");
  const guardianPrivateSecurity = runPsql(`
SELECT n.nspname || ':' || p.prosecdef::text
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE p.oid='private.save_student_guardians(uuid,uuid,jsonb)'::regprocedure;
`).split("\n").at(-1);
  assert.equal(guardianPrivateSecurity, "private:true", "Privileged guardian implementation must remain in private schema");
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
  ('${teacherUser}', 'teacher@example.test', 'Teacher', '${authTeacher}'),
  ('${financeReaderUser}', 'finance@example.test', 'Finance Reader', '${authFinanceReader}');
INSERT INTO public.schools (id, name, slug, status) VALUES
  ('${schoolA}', 'School A', 'school-a', 'active'),
  ('${schoolB}', 'School B', 'school-b', 'active');
INSERT INTO public.school_memberships (school_id, user_id, role, status) VALUES
  ('${schoolA}', '${userA}', 'school_admin', 'active'),
  ('${schoolB}', '${userB}', 'school_admin', 'active'),
  ('${schoolA}', '${teacherUser}', 'teacher', 'active'),
  ('${schoolA}', '${financeReaderUser}', 'school_staff', 'active');
INSERT INTO public.students (id, school_id, admission_number, first_name, last_name) VALUES
  ('${studentA}', '${schoolA}', 'A-001', 'Student', 'A'),
  ('${studentB}', '${schoolB}', 'B-001', 'Student', 'B');
INSERT INTO public.academic_years (id, school_id, name, starts_on, ends_on) VALUES
  ('${yearA}', '${schoolA}', '2026', '2026-01-01', '2026-12-31');
INSERT INTO public.school_classes (id, school_id, academic_year_id, name) VALUES
  ('${classA}', '${schoolA}', '${yearA}', 'Standard 1');
INSERT INTO public.academic_terms (id,school_id,academic_year_id,name,starts_on,ends_on,status)
VALUES ('${termA}','${schoolA}','${yearA}','Term 1','2026-01-01','2026-06-30','active');
INSERT INTO public.guardians (id, school_id, full_name, phone, email) VALUES
  ('${guardianA}', '${schoolA}', 'Guardian A', '+265888000111', 'guardian@example.test');
UPDATE public.academic_years SET status='active' WHERE id='${yearA}';
INSERT INTO public.student_guardians (school_id,student_id,guardian_id,relationship,is_primary,can_receive_sms)
VALUES ('${schoolA}','${studentA}','${guardianA}','Parent',true,true);
INSERT INTO public.class_enrolments (school_id,student_id,class_id,academic_year_id,start_date,status)
VALUES ('${schoolA}','${studentA}','${classA}','${yearA}','2026-01-01','active');
`);

  // Guardian changes must be atomic, tenant-scoped, audited and revoke parent
  // access when a guardian is removed from the student's linked contacts.
  const guardianSave = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_student_guardians(
  '${schoolA}','${studentA}',
  jsonb_build_array(
    jsonb_build_object('guardian_id','${guardianA}','full_name','Guardian A Updated','phone','+265888000111','email','guardian@example.test','relationship','Mother','is_primary',true,'can_receive_sms',true),
    jsonb_build_object('full_name','Guardian B','phone','+265888000222','email','guardian-b@example.test','relationship','Father','is_primary',false,'can_receive_sms',false)
  )
)->>'guardian_count';
COMMIT;
`);
  assert.equal(guardianSave.split("\n").at(-1), "2", "Guardian RPC should add and update contacts in one transaction");
  const guardianB = runPsql(`SELECT id FROM public.guardians WHERE school_id='${schoolA}' AND full_name='Guardian B';`).split("\n").at(-1);
  assert.match(guardianB ?? "", /^[0-9a-f-]{36}$/i, "New guardian should be created within the selected school");
  runPsql(`INSERT INTO public.parent_access_codes(id,school_id,student_id,guardian_id,code_hash,status)
    VALUES ('77000000-0000-4000-8000-000000000001','${schoolA}','${studentA}','${guardianB}','${"a".repeat(64)}','active');`);
  runPsql(`INSERT INTO public.parent_portal_sessions(id,access_code_id,school_id,student_id,guardian_id,token_hash,expires_at)
    VALUES ('78000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000001','${schoolA}','${studentA}','${guardianB}','${"b".repeat(64)}',now()+interval '1 hour');`);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_student_guardians(
  '${schoolA}','${studentA}',
  jsonb_build_array(jsonb_build_object('guardian_id','${guardianA}','full_name','Guardian A Updated','phone','+265888000111','email','guardian@example.test','relationship','Mother','is_primary',true,'can_receive_sms',true))
);
COMMIT;
`);
  const removedGuardian = runPsql(`SELECT count(*) FROM public.student_guardians WHERE school_id='${schoolA}' AND student_id='${studentA}' AND guardian_id='${guardianB}';`);
  assert.equal(removedGuardian.split("\n").at(-1),"0","Removed guardian should no longer be linked to the student");
  const revokedGuardianCode = runPsql(`SELECT status || ':' || (revoked_at IS NOT NULL)::text FROM public.parent_access_codes WHERE id='77000000-0000-4000-8000-000000000001';`);
  assert.equal(revokedGuardianCode.split("\n").at(-1),"revoked:true","Removing a guardian must revoke their active parent access code");
  const revokedGuardianSession = runPsql(`SELECT (revoked_at IS NOT NULL)::text FROM public.parent_portal_sessions WHERE id='78000000-0000-4000-8000-000000000001';`);
  assert.equal(revokedGuardianSession.split("\n").at(-1),"true","Removing a guardian must revoke their active parent portal sessions");
  const guardianAudit = runPsql(`SELECT count(*) FROM public.audit_events WHERE school_id='${schoolA}' AND action='student.guardians.updated' AND entity_id='${studentA}';`);
  assert.equal(guardianAudit.split("\n").at(-1),"2","Each successful guardian update should create an audit event");
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.save_student_guardians('${schoolA}','${studentA}','[]'::jsonb);
COMMIT;
`, true);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_student_guardians('${schoolA}','${studentA}',
  jsonb_build_array(jsonb_build_object('guardian_id','${guardianB}','full_name','Cross School','relationship','Parent','is_primary',true)));
COMMIT;
`, true);
  const invalidPrimary = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_student_guardians('${schoolA}','${studentA}',
  jsonb_build_array(jsonb_build_object('full_name','Guardian A','relationship','Mother','is_primary',false)));
COMMIT;
`, true);
  assert.ok(invalidPrimary !== undefined, "Guardian changes without exactly one primary contact must be rejected");

  runPsql(`
INSERT INTO public.attendance_sessions (
  school_id,class_id,academic_year_id,attendance_date,status,marked_by,submitted_at
) VALUES (
  '${schoolA}','${classA}','${yearA}','2026-05-03','submitted','${userA}',now()
);
INSERT INTO public.attendance_records (school_id,session_id,student_id,status,marked_by)
SELECT '${schoolA}',id,'${studentA}','absent','${userA}'
FROM public.attendance_sessions
WHERE school_id='${schoolA}' AND class_id='${classA}' AND attendance_date='2026-05-03';
`);
const pendingParentAlert = runPsql(`
SELECT channel || ':' || status
FROM public.attendance_parent_alerts
WHERE school_id='${schoolA}' AND student_id='${studentA}';
`);
assert.equal(pendingParentAlert.split("\n").at(-1),"sms:pending_review",
  "Submitting an absent student should create one reviewable SMS alert without sending it");

  // Exercise the real register RPC: draft saves must not alert, but submitting that
  // same register must queue the absent student's guardian alert.
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_student_attendance_register(
  '${schoolA}','${classA}','2026-05-05',
  '[{"student_id":"${studentA}","status":"absent","remarks":null}]'::jsonb,
  false
);
COMMIT;
`);
  const draftRegisterAlertCount = runPsql(`
SELECT count(*) FROM public.attendance_parent_alerts
WHERE school_id='${schoolA}' AND attendance_record_id IN (
  SELECT ar.id FROM public.attendance_records ar
  JOIN public.attendance_sessions s ON s.id=ar.session_id
  WHERE s.school_id='${schoolA}' AND s.attendance_date='2026-05-05'
);
`);
  assert.equal(draftRegisterAlertCount.split("\n").at(-1),"0",
    "Saving a draft attendance register must not queue parent alerts");
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_student_attendance_register(
  '${schoolA}','${classA}','2026-05-05',
  '[{"student_id":"${studentA}","status":"absent","remarks":null}]'::jsonb,
  true
);
COMMIT;
`);
  const submittedRegisterAlertCount = runPsql(`
SELECT count(*) FROM public.attendance_parent_alerts
WHERE school_id='${schoolA}' AND attendance_record_id IN (
  SELECT ar.id FROM public.attendance_records ar
  JOIN public.attendance_sessions s ON s.id=ar.session_id
  WHERE s.school_id='${schoolA}' AND s.attendance_date='2026-05-05'
);
`);
  assert.equal(submittedRegisterAlertCount.split("\n").at(-1),"1",
    "Submitting a previously saved draft must queue one parent alert");
const visibleParentAlerts = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT count(*) FROM public.get_parent_absence_alerts('${schoolA}','2026-05-01','2026-05-31');
COMMIT;
`);
assert.equal(visibleParentAlerts.split("\n").at(-1),"2",
  "An authorised school member can review alerts for both submitted absences");
const directAlertTableAccess = runPsql(`
SELECT has_table_privilege('authenticated','public.attendance_parent_alerts','SELECT')::text;
`);
assert.equal(directAlertTableAccess.split("\n").at(-1),"false",
  "Browser roles cannot read the alert table directly");
runPsql(`
UPDATE public.attendance_records
SET status='present'
WHERE school_id='${schoolA}' AND student_id='${studentA}'
  AND session_id=(SELECT id FROM public.attendance_sessions WHERE school_id='${schoolA}' AND attendance_date='2026-05-03');
`);
const cancelledParentAlert = runPsql(`
SELECT status FROM public.attendance_parent_alerts
WHERE school_id='${schoolA}' AND student_id='${studentA}'
  AND attendance_record_id IN (SELECT ar.id FROM public.attendance_records ar JOIN public.attendance_sessions s ON s.id=ar.session_id WHERE s.attendance_date='2026-05-03');
`);
assert.equal(cancelledParentAlert.split("\n").at(-1),"cancelled",
  "Correcting an absent mark to present should cancel an unsent alert");
runPsql(`
UPDATE public.attendance_records
SET status='absent'
WHERE school_id='${schoolA}' AND student_id='${studentA}'
  AND session_id=(SELECT id FROM public.attendance_sessions WHERE school_id='${schoolA}' AND attendance_date='2026-05-03');
`);
const restoredParentAlert = runPsql(`
SELECT count(*)::text || ':' || min(status)
FROM public.attendance_parent_alerts
WHERE school_id='${schoolA}' AND student_id='${studentA}'
  AND attendance_record_id IN (SELECT ar.id FROM public.attendance_records ar JOIN public.attendance_sessions s ON s.id=ar.session_id WHERE s.attendance_date='2026-05-03');
`);

assert.equal(restoredParentAlert.split("\n").at(-1),"1:pending_review",
  "Re-marking a corrected student absent should restore one pending alert without duplicates");
runPsql(`
UPDATE public.attendance_records SET status='present'
WHERE school_id='${schoolA}' AND student_id='${studentA}'
  AND session_id=(SELECT id FROM public.attendance_sessions
    WHERE school_id='${schoolA}' AND attendance_date='2026-05-03');
UPDATE public.guardians SET phone=null WHERE id='${guardianA}' AND school_id='${schoolA}';
UPDATE public.attendance_records SET status='absent'
WHERE school_id='${schoolA}' AND student_id='${studentA}'
  AND session_id=(SELECT id FROM public.attendance_sessions
    WHERE school_id='${schoolA}' AND attendance_date='2026-05-03');
`);
const missingSmsContact = runPsql(`
SELECT count(*)::text || ':' || min(status)
FROM public.attendance_parent_alerts
WHERE school_id='${schoolA}' AND student_id='${studentA}' AND channel='unavailable'
  AND attendance_record_id IN (SELECT ar.id FROM public.attendance_records ar JOIN public.attendance_sessions s ON s.id=ar.session_id WHERE s.attendance_date='2026-05-03');
`);
assert.equal(missingSmsContact.split("\n").at(-1),"1:missing_contact",
  "Parent alerts must not queue SMS without a consented, usable phone number");


  const staffRegisterCount = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT count(*) FROM public.get_staff_attendance_register('${schoolA}','2026-05-04');
COMMIT;
`);
assert.equal(staffRegisterCount.split("\n").at(-1),"2",
  "Only active teachers and staff should appear in the staff attendance register");
runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_staff_attendance_register(
  '${schoolA}','2026-05-04',
  (SELECT jsonb_agg(jsonb_build_object('membership_id',m.membership_id,'status','present','remarks',null))
   FROM public.get_staff_attendance_register('${schoolA}','2026-05-04') m),
  true
);
COMMIT;
`);
const savedStaffAttendance = runPsql(`
SELECT s.status || ':' || count(*)::text
FROM public.staff_attendance_sessions s
JOIN public.staff_attendance_records r ON r.session_id=s.id
WHERE s.school_id='${schoolA}' AND s.attendance_date='2026-05-04'
GROUP BY s.status;
`);
assert.equal(savedStaffAttendance.split("\n").at(-1),"submitted:2",
  "Staff attendance must save a complete submitted register");
runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT count(*) FROM public.get_staff_attendance_register('${schoolA}','2026-05-04');
COMMIT;
`,true);
const draftInvoiceId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT public.create_fee_invoice_draft('${schoolA}', '${studentA}', '${yearA}', '2026-12-31', 'Draft invoice test',
  '[{"description":"Tuition fees","quantity":1,"unitAmount":125000}]'::jsonb)->>'invoice_id';
COMMIT;
`).split("\n").at(-1);
  assert.ok(draftInvoiceId, "Draft invoice RPC should return an invoice identifier");
  assert.match(draftInvoiceId, /^[0-9a-f-]{36}$/i, "Draft invoice RPC should return a valid invoice identifier");

  const draftInvoiceState = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT i.status || ':' || count(l.id)::text || ':' || sum(l.line_total)::text
FROM public.student_invoices i JOIN public.student_invoice_lines l
  ON l.school_id=i.school_id AND l.invoice_id=i.id
WHERE i.id='${draftInvoiceId}' AND i.school_id='${schoolA}' GROUP BY i.status;
COMMIT;
`);
  assert.equal(draftInvoiceState.split("\n").at(-1), "draft:1:125000.00",
    "Draft invoice and all line items must be created atomically in the requested school");

  runPsql(`
INSERT INTO public.fee_categories(id,school_id,code,name,created_by)
VALUES ('66000000-0000-4000-8000-000000000001','${schoolA}','TUI-S1','Tuition fees','${userA}');
INSERT INTO public.fee_structures(
  id,school_id,academic_year_id,class_id,category_id,name,amount,created_by
) VALUES (
  '67000000-0000-4000-8000-000000000001','${schoolA}','${yearA}','${classA}',
  '66000000-0000-4000-8000-000000000001','Standard 1 tuition',125000,'${userA}'
);
`);
  const classFeeInvoiceId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT (public.create_fee_invoice_draft(
  '${schoolA}','${studentA}','${yearA}',null,'Class fee invoice',
  '[{"description":"Standard 1 tuition","quantity":1,"unitAmount":125000,"categoryId":"66000000-0000-4000-8000-000000000001","feeStructureId":"67000000-0000-4000-8000-000000000001"}]'::jsonb
)->>'invoice_id');
COMMIT;
`).split("\n").at(-1);
  assert.match(classFeeInvoiceId ?? "", /^[0-9a-f-]{36}$/i,
    "A class-specific fee structure can be invoiced for a student actively enrolled in that class");

  runPsql(`
INSERT INTO public.school_classes(id,school_id,academic_year_id,name)
VALUES ('68000000-0000-4000-8000-000000000001','${schoolA}','${yearA}','Standard 2');
INSERT INTO public.fee_structures(
  id,school_id,academic_year_id,class_id,category_id,name,amount,created_by
) VALUES (
  '69000000-0000-4000-8000-000000000001','${schoolA}','${yearA}',
  '68000000-0000-4000-8000-000000000001','66000000-0000-4000-8000-000000000001',
  'Standard 2 tuition',125000,'${userA}'
);
`);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.create_fee_invoice_draft(
  '${schoolA}','${studentA}','${yearA}',null,'Wrong class fee invoice',
  '[{"description":"Standard 2 tuition","quantity":1,"unitAmount":125000,"categoryId":"66000000-0000-4000-8000-000000000001","feeStructureId":"69000000-0000-4000-8000-000000000001"}]'::jsonb
);
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT public.create_fee_invoice_draft('${schoolA}', '${studentB}', '${yearA}', null, '',
  '[{"description":"Cross-school attempt","quantity":1,"unitAmount":100}]'::jsonb);
COMMIT;
`, true);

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

  // Finance records are seeded by the disposable test owner; staff mutations use checked RPCs.
  runPsql(`
INSERT INTO public.fee_categories (id, school_id, code, name, created_by)
VALUES ('${categoryA}', '${schoolA}', 'TUITION', 'Tuition', '${userA}');
INSERT INTO public.fee_structures (
  school_id, academic_year_id, class_id, category_id, name, amount, created_by
) VALUES (
  '${schoolA}', '${yearA}', '${classA}', '${categoryA}', 'Annual tuition', 50000, '${userA}'
);
INSERT INTO public.student_invoices (
  id, school_id, student_id, academic_year_id, invoice_number, due_date, created_by
) VALUES (
  '${invoiceA}', '${schoolA}', '${studentA}', '${yearA}', 'INV-2026-001', '2026-06-30', '${userA}'
);
INSERT INTO public.student_invoice_lines (
  school_id, invoice_id, category_id, description, quantity, unit_amount
) VALUES (
  '${schoolA}', '${invoiceA}', '${categoryA}', 'Annual tuition', 1, 50000
);
INSERT INTO public.student_fee_adjustments (
  id, school_id, invoice_id, adjustment_type, amount, reason, created_by
) VALUES (
  '${adjustmentA}', '${schoolA}', '${invoiceA}', 'scholarship', 5000, 'Approved merit scholarship', '${userA}'
);
`);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT public.review_fee_adjustment('${schoolA}', '${adjustmentA}', 'approved', 'Verified by finance');
SELECT public.issue_fee_invoice('${schoolA}', '${invoiceA}');
SELECT public.record_fee_payment(
  '${schoolA}', '${invoiceA}', 20000, 'cash', 'CASH-001', 'Parent A', '2026-05-01T10:00:00Z', 'First instalment'
);
COMMIT;
`);

  const financeWriteGrants = runPsql(`
SELECT has_table_privilege('authenticated','public.fee_categories','INSERT')::text || ':'
  || has_table_privilege('authenticated','public.fee_structures','INSERT')::text || ':'
  || has_table_privilege('authenticated','public.student_invoices','INSERT')::text || ':'
  || has_table_privilege('authenticated','public.student_invoice_lines','INSERT')::text || ':'
  || has_table_privilege('authenticated','public.student_fee_adjustments','INSERT')::text;
`);
  assert.equal(financeWriteGrants.split("\n").at(-1), "false:false:false:false:false",
    "Browser roles must use finance RPCs rather than direct finance-table writes");

  runPsql(`
INSERT INTO public.fee_structures (
  school_id, academic_year_id, category_id, name, amount, currency_code, created_by
) VALUES (
  '${schoolA}', '${yearA}', '${categoryA}', 'Wrong currency', 100, 'USD', '${userA}'
);
`, true);

  runPsql(`
UPDATE public.schools SET currency_code='USD' WHERE id='${schoolA}';
`, true);

  const partialBalance = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authFinanceReader}', true);
SELECT invoice_total || ':' || paid_total || ':' || outstanding_balance
FROM public.student_invoice_balances WHERE invoice_id = '${invoiceA}';
COMMIT;
`);
  assert.equal(partialBalance.split("\n").at(-1), "45000.00:20000.00:25000.00",
    "The invoice balance must reflect approved scholarships and confirmed partial payments");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT public.record_fee_payment(
  '${schoolA}', '${invoiceA}', 25000, 'bank_transfer', 'BANK-002', 'Parent A', '2026-05-02T10:00:00Z', ''
);
COMMIT;
`);

  const settledBalance = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authFinanceReader}', true);
SELECT invoice_total || ':' || paid_total || ':' || outstanding_balance
FROM public.student_invoice_balances WHERE invoice_id = '${invoiceA}';
COMMIT;
`);
  assert.equal(settledBalance.split("\n").at(-1), "45000.00:45000.00:0.00",
    "The balance must reach zero after the remaining instalment is recorded");

  const parentFeeSnapshot = runPsql(`
SELECT
  (private.parent_finance_snapshot('${schoolA}','${studentA}')->>'outstanding')
  || ':' || (private.parent_finance_snapshot('${schoolA}','${studentA}')->>'totalPaid')
  || ':' || jsonb_array_length(private.parent_finance_snapshot('${schoolA}','${studentA}')->'payments')::text;
`);
  assert.equal(parentFeeSnapshot.split("\n").at(-1), "0.00:45000.00:2",
    "The parent read model must expose only issued fee balances and confirmed receipt allocations");
  const helperExposure = runPsql(`
SELECT has_function_privilege('authenticated', 'private.parent_finance_snapshot(uuid,uuid)', 'EXECUTE');
`);
  assert.equal(helperExposure.split("\n").at(-1), "f",
    "The internal parent fee snapshot must not be directly callable by browser roles");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT public.record_fee_payment('${schoolA}', '${invoiceA}', 1, 'cash', '', '', now(), '');
COMMIT;
`, true);

  runPsql(`
INSERT INTO public.student_invoice_lines (
  school_id, invoice_id, description, quantity, unit_amount
) VALUES ('${schoolA}', '${invoiceA}', 'Late change', 1, 100);
`, true);

  const schoolBInvoices = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authB}', true);
SELECT count(*) FROM public.student_invoices;
COMMIT;
`);
  assert.equal(schoolBInvoices.split("\n").at(-1), "0",
    "School B must not see School A invoices");

  const teacherInvoices = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authTeacher}', true);
SELECT count(*) FROM public.student_invoices;
COMMIT;
`);
  assert.equal(teacherInvoices.split("\n").at(-1), "0",
    "Teachers without finance permission must not see invoices");

  const financeReaderInvoices = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authFinanceReader}', true);
SELECT count(*) FROM public.student_invoices;
COMMIT;
`);
  assert.equal(financeReaderInvoices.split("\n").at(-1), "3",
    "Finance-read staff can view their school's invoice records");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authFinanceReader}', true);
INSERT INTO public.fee_categories (school_id, code, name, created_by)
VALUES ('${schoolA}', 'DENIED', 'Denied category', '${financeReaderUser}');
COMMIT;
`, true);

  const noticeTableGrant = runPsql(`
SELECT has_table_privilege('authenticated','public.school_notices','SELECT')::text
  || ':' || has_table_privilege('authenticated','public.school_notices','INSERT')::text;
`);
  assert.equal(noticeTableGrant.split("\n").at(-1), "false:false",
    "Browser roles must use the notice RPCs rather than direct table access");

  const createdNotice = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_notice(
  '${schoolA}',null,'Term examination arrangements',
  'The examination timetable is available from the academic office.',
  'academic','all_school','draft',false
);
COMMIT;
`);
  const noticeId = createdNotice.split("\n").at(-1);
  assert.match(noticeId ?? "", /^[0-9a-f-]{36}$/i, "An authorised owner can save a notice draft");

  const teacherCanReadNotices = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT count(*) FROM public.get_school_notices('${schoolA}','all',null,null,100);
COMMIT;
`);
  assert.equal(teacherCanReadNotices.split("\n").at(-1), "0",
    "Read-only teachers must not see unpublished notice drafts");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.save_school_notice(
  '${schoolA}',null,'Unauthorised notice',
  'This write should be rejected by the notices permission check.',
  'academic','all_school','published',false
);
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT count(*) FROM public.get_school_notices('${schoolA}','all',null,null,100);
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_notice(
  '${schoolA}','${noticeId}','Term examination arrangements',
  'The examination timetable is available from the academic office.',
  'academic','all_school','published',true
);
COMMIT;
`);
  const publishedNotice = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT notice_status || ':' || pinned::text
FROM public.get_school_notices('${schoolA}','published',null,null,100)
WHERE notice_id='${noticeId}';
COMMIT;
`);
  assert.equal(publishedNotice.split("\n").at(-1), "published:true",
    "An authorised editor can publish and pin a notice");

  const teacherPublishedNotice = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT count(*) FROM public.get_school_notices('${schoolA}','published',null,null,100);
COMMIT;
`);
  assert.equal(teacherPublishedNotice.split("\n").at(-1), "1",
    "Read-only teachers can view published notices");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_notice(
  '${schoolA}','${noticeId}','Term examination arrangements',
  'The examination timetable is available from the academic office.',
  'academic','all_school','archived',false
);
COMMIT;
`);
  const archivedNotice = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT notice_status || ':' || (archived_at IS NOT NULL)::text
FROM public.get_school_notices('${schoolA}','archived',null,null,100)
WHERE notice_id='${noticeId}';
COMMIT;
`);
  assert.equal(archivedNotice.split("\n").at(-1), "archived:true",
    "Archiving a notice records its archived state and timestamp");

  const settingsTableGrant = runPsql(`
SELECT has_table_privilege('authenticated','public.schools','UPDATE')::text;
`);
  assert.equal(settingsTableGrant.split("\n").at(-1), "false",
    "School settings must be changed through owner-checked RPCs, not direct table writes");

  runPsql(`
UPDATE public.school_memberships SET role='school_owner'
WHERE school_id='${schoolB}' AND user_id='${userB}';
`);
  const ownerSettings = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT school_name || ':' || school_type || ':' || array_to_string(education_levels,',')
FROM public.get_school_settings('${schoolB}');
COMMIT;
`);
  assert.equal(ownerSettings.split("\n").at(-1), "School B:other:primary",
    "Only the school owner can read school-wide settings");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT public.update_school_settings(
  '${schoolB}','School B Community School','community',
  ARRAY['primary','secondary'],'REG-001','+265 888 000 222',
  'office@school-b.test','https://school-b.test','Ntcheu','Area 1'
);
COMMIT;
`);
  const updatedSettings = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT school_name || ':' || school_type || ':' || array_to_string(education_levels,',')
  || ':' || currency_code || ':' || district
FROM public.get_school_settings('${schoolB}');
COMMIT;
`);
  assert.equal(updatedSettings.split("\n").at(-1), "School B Community School:community:primary,secondary:MWK:Ntcheu",
    "School owner can update profile fields while configured currency remains unchanged");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.get_school_settings('${schoolA}');
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT public.update_school_settings(
  '${schoolB}','Invalid website','community',ARRAY['primary'],
  null,null,null,'ftp://school-b.test',null,null
);
COMMIT;
`, true);

  const subjectTableGrants = runPsql(`
SELECT has_table_privilege('authenticated','public.school_subjects','SELECT')::text
  || ':' || has_table_privilege('authenticated','public.school_class_subjects','INSERT')::text;
`);
  assert.equal(subjectTableGrants.split("\n").at(-1), "false:false",
    "Subject records must be accessed through permission-checked RPCs");

  const subjectIdResult = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_subject(
  '${schoolA}',null,'ENG','English Language','Core language subject','active'
);
COMMIT;
`);
  const subjectId = subjectIdResult.split("\n").at(-1);
  assert.match(subjectId ?? "", /^[0-9a-f-]{36}$/i,
    "An authorised academic editor can create a school subject");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.set_school_class_subject('${schoolA}','${yearA}','${classA}','${subjectId}',true);
COMMIT;
`);
  const classSubject = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT class_name || ':' || subject_code || ':' || subject_name
FROM public.get_school_class_subjects('${schoolA}','${yearA}');
COMMIT;
`);
  assert.equal(classSubject.split("\n").at(-1), "Standard 1:ENG:English Language",
    "An assigned subject is visible on its class and academic year");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_subject(
  '${schoolA}',null,'eng','Duplicate English','Duplicate code','active'
);
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT count(*) FROM public.get_school_subjects('${schoolA}');
COMMIT;
`, true);

  const assessmentTableGrants = runPsql(`
SELECT has_table_privilege('authenticated','public.school_assessments','SELECT')::text
  || ':' || has_table_privilege('authenticated','public.school_assessment_scores','INSERT')::text;
`);
  assert.equal(assessmentTableGrants.split("\n").at(-1), "false:false",
    "Assessment and result records must be accessed through permission-checked RPCs");

  const assessmentId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment(
  '${schoolA}',null,'${yearA}','${termA}','${classA}','${subjectId}',
  'Term 1 English Test','test','2026-05-15',100
);
COMMIT;
`).split("\n").at(-1);
  assert.match(assessmentId ?? "", /^[0-9a-f-]{36}$/i,
    "An academic editor can create an assessment for an assigned class subject");

  const assessmentRoster = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT student_name FROM public.get_school_assessment_register('${schoolA}','${assessmentId}');
COMMIT;
`);
  assert.equal(assessmentRoster.split("\n").at(-1), "Student A",
    "Assessment register loads active students enrolled in the selected class and year");

  const scorePayload = `jsonb_build_array(jsonb_build_object(
    'student_id','${studentA}'::uuid,'score_status','scored','marks',75,'remarks','Good progress'
  ))`;
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment_scores('${schoolA}','${assessmentId}',${scorePayload},false);
COMMIT;
`);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment_scores('${schoolA}','${assessmentId}',${scorePayload},true);
COMMIT;
`);
  const publishedAssessment = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT assessment_status || ':' || score_count::text || ':' || roster_count::text
FROM public.get_school_assessments('${schoolA}','${yearA}',null,'${classA}')
WHERE assessment_id='${assessmentId}';
COMMIT;
`);
  assert.equal(publishedAssessment.split("\n").at(-1), "published:1:1",
    "Results can be published only after every active student has a result");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment_scores('${schoolA}','${assessmentId}',${scorePayload},false);
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.reopen_school_assessment('${schoolA}','${assessmentId}');
COMMIT;
`);
  const revisedPayload = `jsonb_build_array(jsonb_build_object(
    'student_id','${studentA}'::uuid,'score_status','scored','marks',80,'remarks','Rechecked'
  ))`;
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment_scores('${schoolA}','${assessmentId}',${revisedPayload},true);
COMMIT;
`);
  const revisedResult = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT marks::text FROM public.get_school_assessment_register('${schoolA}','${assessmentId}');
COMMIT;
`);
  assert.equal(revisedResult.split("\n").at(-1), "80.00",
    "Reopened results can be corrected and published with an audit trail");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_grade_band('${schoolA}',null,'A','Excellent',80,100,1,'Top performance');
COMMIT;
`);
  const gradeBandList = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT grade_code || ':' || min_percentage::text || ':' || max_percentage::text
FROM public.get_school_grade_bands('${schoolA}');
COMMIT;
`);
  assert.equal(gradeBandList.split("\n").at(-1), "A:80.00:100.00",
    "School grading bands can be configured and read by academic staff");
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_grade_band('${schoolA}',null,'B','Very good',75,85,2,'Overlaps A');
COMMIT;
`, true);

  runPsql(`
UPDATE public.students SET student_id_number='STU-001' WHERE id='${studentA}';
INSERT INTO public.guardians(id,school_id,full_name) VALUES ('63000000-0000-4000-8000-000000000001','${schoolA}','Guardian A');
INSERT INTO public.student_guardians(school_id,student_id,guardian_id,relationship)
VALUES ('${schoolA}','${studentA}','63000000-0000-4000-8000-000000000001','Parent');
INSERT INTO public.parent_access_codes(id,school_id,student_id,guardian_id,code_hash,status)
VALUES ('64000000-0000-4000-8000-000000000001','${schoolA}','${studentA}',
  '63000000-0000-4000-8000-000000000001','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb','active');
INSERT INTO public.parent_portal_sessions(
  id,access_code_id,school_id,student_id,guardian_id,token_hash,expires_at
) VALUES (
  '65000000-0000-4000-8000-000000000001','64000000-0000-4000-8000-000000000001',
  '${schoolA}','${studentA}','63000000-0000-4000-8000-000000000001',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',now()+interval '1 hour'
);
`);
  runPsql(`
INSERT INTO public.school_notices(
  id,school_id,title,body,category,audience,status,pinned,created_by,updated_by,published_at
) VALUES
  ('77000000-0000-4000-8000-000000000001','${schoolA}','School closure notice',
   'The school will be closed for the public holiday.','administration','all_school','published',false,'${userA}','${userA}',now()),
  ('77000000-0000-4000-8000-000000000002','${schoolA}','Parents meeting',
   'Parents are invited to the end of term meeting.','events','parents_guardians','published',true,'${userA}','${userA}',now()),
  ('77000000-0000-4000-8000-000000000003','${schoolA}','Student club notice',
   'Students should register for clubs this week.','events','students','published',false,'${userA}','${userA}',now()),
  ('77000000-0000-4000-8000-000000000004','${schoolA}','Draft parent notice',
   'This notice is still being prepared for parents.','administration','parents_guardians','draft',false,'${userA}','${userA}',null);
`);
  runPsql(`
INSERT INTO public.student_invoices(
  id,school_id,student_id,academic_year_id,invoice_number,issue_date,due_date,
  status,currency_code,notes,created_by,issued_by,issued_at
) VALUES (
  '71000000-0000-4000-8000-000000000001','${schoolA}','${studentA}','${yearA}',
  'PARENT-INV-001','2026-05-01','2026-05-31','draft','MWK','Term fees',
  '${userA}',null,null
);
INSERT INTO public.student_invoice_lines(
  id,school_id,invoice_id,description,quantity,unit_amount
) VALUES (
  '72000000-0000-4000-8000-000000000001','${schoolA}',
  '71000000-0000-4000-8000-000000000001','Tuition fees',1,100000
);
UPDATE public.student_invoices
SET status='issued',issued_by='${userA}',issued_at=now()
WHERE id='71000000-0000-4000-8000-000000000001';
INSERT INTO public.student_fee_adjustments(
  id,school_id,invoice_id,adjustment_type,amount,reason,status,
  created_by,reviewed_by,reviewed_at
) VALUES (
  '76000000-0000-4000-8000-000000000001','${schoolA}',
  '71000000-0000-4000-8000-000000000001','discount',5000,'Approved bursary discount',
  'approved','${userA}','${userA}',now()
);
INSERT INTO public.fee_payments(
  id,school_id,receipt_number,amount,currency_code,payment_method,status,
  payer_name,reference,notes,paid_at,recorded_by
) VALUES (
  '74000000-0000-4000-8000-000000000001','${schoolA}','PARENT-RCP-001',
  25000,'MWK','mobile_money','confirmed','Guardian A','TX-001','Term payment',
  '2026-05-10T10:00:00Z','${userA}'
);
INSERT INTO public.fee_payment_allocations(
  id,school_id,payment_id,invoice_id,amount
) VALUES (
  '75000000-0000-4000-8000-000000000001','${schoolA}',
  '74000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001',25000
);
`);

  const parentPortalSessionText = runPsql(`
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.get_parent_portal_session('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
COMMIT;
`);
  const parentPortalSession = JSON.parse(parentPortalSessionText.split("\n").at(-1) ?? "null");
  assert.equal(parentPortalSession.notices.length, 2,
    "The parent portal returns only published all-school and parent/guardian notices");
  assert.deepEqual(parentPortalSession.notices.map((notice: { title: string }) => notice.title).sort(),
    ["Parents meeting", "School closure notice"],
    "Student-only and draft notices are not exposed to parent sessions");
  assert.equal(parentPortalSession.resultsAvailable, true,
    "The verified parent portal identifies published results as an available feature");
  assert.equal(parentPortalSession.results.length, 1,
    "The parent portal returns only published assessments for the linked student");
  assert.equal(parentPortalSession.results[0].subjects[0].score, 80,
    "The parent portal displays the published percentage, not raw marks");
  assert.equal(parentPortalSession.results[0].subjects[0].grade, "A",
    "The parent portal applies the school's configured grading band");
  assert.equal(parentPortalSession.results[0].subjects[0].remark, "Rechecked",
    "The parent portal includes the published teacher remark");
  assert.equal(parentPortalSession.fees.available, true,
    "The verified parent portal exposes the linked student's finance summary");
  assert.equal(parentPortalSession.fees.currency, "MWK",
    "Parent fee totals use the school's configured currency");
  const expectedParentFinance = runPsql(`
SELECT coalesce(sum(invoice_total),0)::text || ':' ||
       coalesce(sum(paid_total),0)::text || ':' ||
       coalesce(sum(greatest(outstanding_balance,0)),0)::text
FROM public.student_invoice_balances
WHERE school_id='${schoolA}' AND student_id='${studentA}' AND status='issued';
`).split("\n").at(-1)?.split(":").map(Number) ?? [];
  assert.equal(parentPortalSession.fees.totalBilled, expectedParentFinance[0],
    "Parent fee totals match the issued invoice ledger, including approved adjustments");
  assert.equal(parentPortalSession.fees.totalPaid, expectedParentFinance[1],
    "Parent fee totals include confirmed allocated payments only");
  assert.equal(parentPortalSession.fees.outstanding, expectedParentFinance[2],
    "Parent portal outstanding balance is calculated from issued invoices");
  const parentInvoice = parentPortalSession.fees.invoices.find((invoice: { invoiceNumber: string }) => invoice.invoiceNumber === "PARENT-INV-001");
  assert.ok(parentInvoice, "Parents can see their linked student's issued invoice history");
  assert.equal(parentInvoice.total, 95000,
    "The invoice history includes the approved discount in the invoice total");
  assert.equal(parentInvoice.paid, 25000,
    "The invoice history includes confirmed allocated payments");
  assert.equal(parentInvoice.outstanding, 70000,
    "The invoice history calculates the remaining balance");
  assert.ok(parentPortalSession.fees.payments.some((payment: { receiptNumber: string }) => payment.receiptNumber === "PARENT-RCP-001"),
    "Parents can see confirmed payment receipt history");

  const parentLastSeen = runPsql(`
SELECT (last_seen_at IS NOT NULL)::text FROM public.parent_portal_sessions
WHERE token_hash='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
`);
  assert.equal(parentLastSeen.split("\n").at(-1), "true",
    "Reading the verified parent session updates its last-seen timestamp");

  runPsql(`
UPDATE public.parent_portal_sessions SET revoked_at=now()
WHERE token_hash='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
`);
  const revokedParentSession = runPsql(`
SELECT public.get_parent_portal_session('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') IS NULL;
`);
  assert.equal(revokedParentSession.split("\n").at(-1), "t",
    "Revoked parent sessions cannot read published results");


  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT count(*) FROM public.get_school_assessment_register('${schoolB}','${assessmentId}');
COMMIT;
`, true);

  const incompleteAssessmentId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment(
  '${schoolA}',null,'${yearA}','${termA}','${classA}','${subjectId}',
  'Incomplete English Test','test','2026-05-20',50
);
COMMIT;
`).split("\n").at(-1);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment_scores('${schoolA}','${incompleteAssessmentId}','[]'::jsonb,true);
COMMIT;
`, true);

  const pendingScorePayload = `jsonb_build_array(jsonb_build_object(
    'student_id','${studentA}'::uuid,'score_status','pending','marks',null
  ))`;
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment_scores('${schoolA}','${incompleteAssessmentId}',${pendingScorePayload},true);
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_assessment(
  '${schoolA}',null,'${yearA}','${termA}','${classA}','${subjectId}',
  'Out of term','test','2026-07-01',50
);
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_subject(
  '${schoolA}','${subjectId}','ENG','English Language','Core language subject','archived'
);
COMMIT;
`);
  const archivedSubject = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT subject_status || ':' || assignment_count::text
FROM public.get_school_subjects('${schoolA}')
WHERE subject_id='${subjectId}';
COMMIT;
`);
  assert.equal(archivedSubject.split("\n").at(-1), "archived:1",
    "Archiving a subject preserves historical class assignments");

  const staffTableGrants = runPsql(`
SELECT has_table_privilege('authenticated','public.school_staff_profiles','SELECT')::text
  || ':' || has_table_privilege('authenticated','public.school_staff_leave_requests','INSERT')::text;
`);
  assert.equal(staffTableGrants.split("\n").at(-1), "false:false",
    "Staff HR records must be accessed through permission-checked RPCs");

  const teacherMembership = runPsql(`
SELECT id FROM public.school_memberships
WHERE school_id='${schoolA}' AND user_id='${teacherUser}';
`).split("\n").at(-1);
  assert.match(teacherMembership ?? "", /^[0-9a-f-]{36}$/i);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_staff_profile(
  '${schoolA}','${teacherMembership}','T-001','Mathematics Teacher',
  'Mathematics','full_time','active','2025-01-01',null
);
COMMIT;
`);
  const staffDirectoryEntry = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT full_name || ':' || member_role || ':' || employee_number || ':' || job_title
FROM public.get_school_staff_directory('${schoolA}')
WHERE membership_id='${teacherMembership}';
COMMIT;
`);
  assert.equal(staffDirectoryEntry.split("\n").at(-1), "Teacher:teacher:T-001:Mathematics Teacher",
    "Staff members can view the school staff directory and their profile details");

  const leaveRequestIdResult = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.submit_staff_leave_request(
  '${schoolA}','sick','2026-06-01','2026-06-03','Medical appointment and recovery'
);
COMMIT;
`);
  const leaveRequestId = leaveRequestIdResult.split("\n").at(-1);
  assert.match(leaveRequestId ?? "", /^[0-9a-f-]{36}$/i,
    "An active teacher can submit a leave request");

  const managerLeaveQueue = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT count(*) FROM public.get_school_staff_leave_requests('${schoolA}');
COMMIT;
`);
  assert.equal(managerLeaveQueue.split("\n").at(-1), "1",
    "School administrators can review their school's leave queue");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT count(*) FROM public.get_school_staff_leave_requests('${schoolA}');
COMMIT;
`, true);

  const ownLeaveRequest = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT request_status || ':' || leave_type
FROM public.get_my_staff_leave_requests('${schoolA}')
WHERE request_id='${leaveRequestId}';
COMMIT;
`);
  assert.equal(ownLeaveRequest.split("\n").at(-1), "pending:sick",
    "Staff can view the status of their own leave request");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.review_staff_leave_request('${schoolA}','${leaveRequestId}','approved','Approved by administration');
COMMIT;
`);
  const approvedLeave = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT request_status || ':' || (reviewed_at IS NOT NULL)::text
FROM public.get_my_staff_leave_requests('${schoolA}')
WHERE request_id='${leaveRequestId}';
COMMIT;
`);
  assert.equal(approvedLeave.split("\n").at(-1), "approved:true",
    "Managers can approve leave and the decision is visible to the requester");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.submit_staff_leave_request(
  '${schoolA}','annual','2026-06-02','2026-06-04','Overlapping leave request'
);
COMMIT;
`, true);

  const secondLeaveRequestId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.submit_staff_leave_request(
  '${schoolA}','annual','2026-06-05','2026-06-06','Family responsibility'
);
COMMIT;
`).split("\n").at(-1);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.cancel_my_staff_leave_request('${schoolA}','${secondLeaveRequestId}');
COMMIT;
`);
  const cancelledLeave = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT request_status FROM public.get_my_staff_leave_requests('${schoolA}')
WHERE request_id='${secondLeaveRequestId}';
COMMIT;
`);
  assert.equal(cancelledLeave.split("\n").at(-1), "cancelled",
    "Staff can cancel their own pending leave request");

  const managerLeaveId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.submit_staff_leave_request(
  '${schoolA}','annual','2026-07-01','2026-07-02','Personal leave'
);
COMMIT;
`).split("\n").at(-1);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.review_staff_leave_request('${schoolA}','${managerLeaveId}','approved',null);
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
