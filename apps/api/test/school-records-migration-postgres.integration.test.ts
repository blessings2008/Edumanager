import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

const databaseUrl = process.env.EDUMANAGER_SCHOOL_RECORDS_TEST_DATABASE_URL;
const skipReason = databaseUrl
  ? false
  : "Set EDUMANAGER_SCHOOL_RECORDS_TEST_DATABASE_URL to run disposable PostgreSQL school-record migration tests.";

const migrationDirectory = new URL("../../../supabase/migrations/", import.meta.url);
const migrationFiles = await readdir(migrationDirectory);
const readMigrationBySuffix = async (suffix: string) => {
  const matches = migrationFiles.filter(name => name.endsWith(suffix));
  assert.equal(matches.length, 1, `Expected exactly one migration ending in ${suffix}; found ${matches.length}.`);
  return readFile(new URL(matches[0], migrationDirectory), "utf8");
};

const initialMigration = await readFile(
  new URL("../../../supabase/migrations/20261111174756_initial_school_tenancy_foundation.sql", import.meta.url), "utf8",
);
const alignmentMigration = await readFile(
  new URL("../../../supabase/migrations/20261202220653_align_identity_schema_contracts.sql", import.meta.url), "utf8",
);
const schoolRecordsMigration = await readFile(
  new URL("../../../supabase/migrations/20261202221434_school_records_foundation.sql", import.meta.url), "utf8",
);
const authMappingMigration = await readFile(
  new URL("../../../supabase/migrations/20261202220659_supabase_auth_identity_mapping.sql", import.meta.url), "utf8",
);
const authReadPoliciesMigration = await readFile(
  new URL("../../../supabase/migrations/20261202221440_school_records_authenticated_read_policies.sql", import.meta.url), "utf8",
);
const runtimeRolePoliciesMigration = await readFile(
  new URL("../../../supabase/migrations/20261202221854_scope_transaction_rls_to_runtime_role.sql", import.meta.url), "utf8",
);
const financeMigration = await readFile(
  new URL("../../../supabase/migrations/20261208215903_finance_fee_ledger_foundation.sql", import.meta.url), "utf8",
);
const financeInvoiceDraftMigration = await readFile(
  new URL("../../../supabase/migrations/20261208215910_finance_invoice_draft_rpc.sql", import.meta.url), "utf8",
);
const financeWriteRpcOnlyMigration = await readFile(
  new URL("../../../supabase/migrations/20261208215916_finance_write_rpc_only.sql", import.meta.url), "utf8",
);
const financeFeeSetupMigration = await readFile(
  new URL("../../../supabase/migrations/20261208215921_finance_fee_setup_rpcs.sql", import.meta.url), "utf8",
);
const financePaymentActionsMigration = await readFile(
  new URL("../../../supabase/migrations/20261217072705_fee_payment_receipts_and_reversals.sql", import.meta.url), "utf8",
);
const feeCollectionReportingMigration = await readFile(
  new URL("../../../supabase/migrations/20261217072718_fee_collection_reporting.sql", import.meta.url), "utf8",
);
const paychanguClearingMigration = await readMigrationBySuffix("_paychangu_clearing_account_for_fee_posting.sql");
const financeEntitlementBoundaryMigration = await readMigrationBySuffix("_separate_manual_and_advanced_finance_entitlements.sql");
const schoolPayChanguMigrations = await Promise.all([
  "20261230161640_school_paychangu_connect_foundation.sql",
  "20261230161649_school_paychangu_fee_checkout.sql",
].map(fileName => readFile(
  new URL(`../../../supabase/migrations/${fileName}`, import.meta.url), "utf8",
)));
const advancedFinanceMigrations = await Promise.all([
  "20261226084653_class_fee_packages_auto_assignment.sql",
  "20261226102336_student_fee_accounts_without_invoices.sql",
  "20261226194722_advanced_finance_accounting_foundation.sql",
  "20261226194753_school_expense_and_supplier_management.sql",
  "20261226194806_fee_category_income_mapping.sql",
  "20261226194812_fee_payment_charge_allocation_foundation.sql",
  "20261226194821_allocate_fee_payment_to_charges.sql",
  "20261226194827_post_allocated_fee_receipt.sql",
  "20261226194833_accrual_fee_charge_posting.sql",
  "20261226194839_accrual_fee_receipt_posting.sql",
  "20261226194846_balanced_receipt_reversals.sql",
  "20261226194900_guard_posted_fee_charges.sql",
  "20261226194906_atomic_fee_receipt_posting.sql",
  "20261226195000_school_finance_budgets.sql",
  "20261226195010_school_finance_cost_centres.sql",
  "_allow_fee_charge_journal_source.sql",
].map(fileName => fileName.startsWith("_") ? readMigrationBySuffix(fileName) : readFile(
  new URL(`../../../supabase/migrations/${fileName}`, import.meta.url), "utf8",
)));
const attendanceMigration = await readFile(
  new URL("../../../supabase/migrations/20261207070245_student_attendance_management.sql", import.meta.url), "utf8",
);
const attendanceReportingMigration = await readFile(
  new URL("../../../supabase/migrations/20261207070607_attendance_reporting.sql", import.meta.url), "utf8",
);
const attendanceReportsSubmittedOnlyMigration = await readFile(
  new URL("../../../supabase/migrations/20261217072713_attendance_reports_submitted_only.sql", import.meta.url), "utf8",
);
const attendanceParentAlertsMigration = await readFile(
  new URL("../../../supabase/migrations/20261209093617_attendance_parent_absence_alerts.sql", import.meta.url), "utf8",
);
const staffAttendanceMigration = await readFile(
  new URL("../../../supabase/migrations/20261209093623_staff_attendance_register.sql", import.meta.url), "utf8",
);
const schoolNoticesMigration = await readFile(
  new URL("../../../supabase/migrations/20261209093629_school_notices.sql", import.meta.url), "utf8",
);
const schoolSettingsMigration = await readFile(
  new URL("../../../supabase/migrations/20261209093634_school_settings_management.sql", import.meta.url), "utf8",
);
const studentRegistrationMigration = await readFile(
  new URL("../../../supabase/migrations/20261205214845_student_registration_identifiers_and_profiles.sql", import.meta.url), "utf8",
);
const studentImportIdempotencyMigration = await readFile(
  new URL("../../../supabase/migrations/20261231055202_student_import_idempotency.sql", import.meta.url), "utf8",
);
const schoolSubjectsMigration = await readFile(
  new URL("../../../supabase/migrations/20261209093641_school_subjects_and_class_assignments.sql", import.meta.url), "utf8",
);
const scheduleIdentifiersMigration = await readFile(
  new URL("../../../supabase/migrations/20261205230438_school_schedule_identifiers.sql", import.meta.url), "utf8",
);
const scheduleIntegrityMigration = await readFile(
  new URL("../../../supabase/migrations/20261209132724_enforce_timetable_conflicts_and_published_schedule_protection.sql", import.meta.url), "utf8",
);
const scheduleReassignmentMigration = await readFile(
  new URL("../../../supabase/migrations/20261209132737_prevent_schedule_entry_reassignment.sql", import.meta.url), "utf8",
);
const scheduleCascadeMigration = await readFile(
  new URL("../../../supabase/migrations/20261209214938_fix_timetable_cascade_and_insert_lifecycle.sql", import.meta.url), "utf8",
);
const teacherClassAssignmentMigration = await readFile(
  new URL("../../../supabase/migrations/20261231055152_teacher_class_assignment_security.sql", import.meta.url), "utf8",
);
const teacherAcademicScopeMigration = await readFile(
  new URL("../../../supabase/migrations/20261231055158_teacher_academic_scope_guards.sql", import.meta.url), "utf8",
);
const staffHrMigration = await readFile(
  new URL("../../../supabase/migrations/20261209093647_staff_hr_management.sql", import.meta.url), "utf8",
);
const assessmentsMigration = await readFile(
  new URL("../../../supabase/migrations/20261209093653_school_assessments_and_results.sql", import.meta.url), "utf8",
);
const gradingScalesMigration = await readFile(
  new URL("../../../supabase/migrations/20261209093659_school_grading_scales.sql", import.meta.url), "utf8",
);
const parentResultsMigration = await readFile(
  new URL("../../../supabase/migrations/20261209093706_parent_portal_published_results.sql", import.meta.url), "utf8",
);
const publishedGradeSnapshotsMigration = await readFile(
  new URL("../../../supabase/migrations/20261217072647_snapshot_published_result_grades.sql", import.meta.url), "utf8",
);
const academicTranscriptMigration = await readFile(
  new URL("../../../supabase/migrations/20261217072709_student_academic_transcript.sql", import.meta.url), "utf8",
);
const guardianManagementMigration = await readFile(
  new URL("../../../supabase/migrations/20261209093712_student_guardian_management.sql", import.meta.url), "utf8",
);
const staffDocumentsMigration = await readFile(
  new URL("../../../supabase/migrations/20261209144003_staff_hr_document_management.sql", import.meta.url), "utf8",
);
const staffLeaveBalancesMigration = await readFile(
  new URL("../../../supabase/migrations/20261209150909_staff_leave_entitlements_and_balances.sql", import.meta.url), "utf8",
);
const payrollMigration = await readFile(
  new URL("../../../supabase/migrations/20261209215838_school_payroll_and_payslips.sql", import.meta.url), "utf8",
);
const payrollVoidReplacementMigration = await readFile(
  new URL("../../../supabase/migrations/20261209220255_allow_payroll_replacement_after_void.sql", import.meta.url), "utf8",
);
const payrollSegmentsMigration = await readFile(
  new URL("../../../supabase/migrations/20261209220746_fix_payroll_salary_segments_and_final_pay.sql", import.meta.url), "utf8",
);
const payrollDisableTaxMigration = await readFile(
  new URL("../../../supabase/migrations/20261209225814_disable_automatic_tax_withholding.sql", import.meta.url), "utf8",
);
const payrollRemoveTaxMetadataMigration = await readFile(
  new URL("../../../supabase/migrations/20261209225834_remove_tax_metadata_from_payroll_items.sql", import.meta.url), "utf8",
);
const payrollReportingMigration = await readFile(
  new URL("../../../supabase/migrations/20261217072725_payroll_reporting.sql", import.meta.url), "utf8",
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
  return expectFailure ? `${result.stdout}\n${result.stderr}`.trim() : result.stdout.trim();
}

function resetSchema(): void {
  runPsql(`
DO $roles$
BEGIN
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE 'CREATE ROLE anon NOLOGIN'; END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE 'CREATE ROLE authenticated NOLOGIN'; END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE 'CREATE ROLE service_role NOLOGIN'; END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
END
$roles$;
DROP SCHEMA IF EXISTS public CASCADE;
DROP SCHEMA IF EXISTS auth CASCADE;
DROP SCHEMA IF EXISTS private CASCADE;
DROP SCHEMA IF EXISTS storage CASCADE;
CREATE SCHEMA public AUTHORIZATION CURRENT_USER;
GRANT ALL ON SCHEMA public TO PUBLIC;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid primary key);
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
  const payrollApproverUser = "10000000-0000-4000-8000-000000000005";
  const authA = "11000000-0000-4000-8000-000000000001";
  const authB = "11000000-0000-4000-8000-000000000002";
  const authTeacher = "11000000-0000-4000-8000-000000000003";
  const authFinanceReader = "11000000-0000-4000-8000-000000000004";
  const authPayrollApprover = "11000000-0000-4000-8000-000000000005";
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
CREATE OR REPLACE FUNCTION private.school_member_effective_permissions(p_school_id uuid,p_user_id uuid)
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $test$
  SELECT coalesce((
    SELECT private.school_role_permissions(m.role)
    FROM public.school_memberships m
    JOIN public.schools s ON s.id=m.school_id AND s.status='active'
    JOIN public.users u ON u.id=m.user_id AND u.status='active'
    WHERE m.school_id=p_school_id AND m.user_id=p_user_id AND m.status='active'
  ),ARRAY[]::text[])
$test$;
CREATE OR REPLACE FUNCTION private.school_feature_enabled(p_school_id uuid,p_feature_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $test$
  SELECT EXISTS(SELECT 1 FROM public.schools s WHERE s.id=p_school_id AND s.status='active')
$test$;
CREATE OR REPLACE FUNCTION public.platform_check_school_entitlement(
  p_auth_user_id uuid,p_school_id uuid,p_entitlement_key text
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $test$
  SELECT CASE
    WHEN p_entitlement_key='finance' AND p_school_id='20000000-0000-4000-8000-000000000002'::uuid
      THEN jsonb_build_object('allowed',false,'reason','entitlement_not_in_plan','accessMode','full')
    ELSE jsonb_build_object('allowed',true,'reason','entitlement_granted','accessMode','full')
  END
$test$;
CREATE OR REPLACE FUNCTION private.has_full_finance_subscription(p_school_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $test$
  SELECT coalesce((public.platform_check_school_entitlement(auth.uid(),p_school_id,'finance')->>'allowed')::boolean,false)
$test$;
CREATE OR REPLACE FUNCTION private.random_numeric_code(p_length integer)
RETURNS text LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $rand$
  SELECT string_agg((floor(random()*10)::integer)::text,'')
  FROM generate_series(1,p_length)
$rand$;
`);
  runPsql(financeMigration);
  runPsql(financeInvoiceDraftMigration);
  runPsql(financeWriteRpcOnlyMigration);
  runPsql(financeFeeSetupMigration);
  runPsql(financePaymentActionsMigration);
  runPsql(feeCollectionReportingMigration);
  for (const migration of advancedFinanceMigrations) runPsql(migration);
  runPsql(attendanceMigration);
  runPsql(attendanceReportingMigration);
  runPsql(attendanceReportsSubmittedOnlyMigration);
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
  for (const migration of schoolPayChanguMigrations) runPsql(migration);
  runPsql(studentRegistrationMigration);
  runPsql(studentImportIdempotencyMigration);
  runPsql(schoolSubjectsMigration);
  runPsql(scheduleIdentifiersMigration);
  runPsql(scheduleIntegrityMigration);
  runPsql(scheduleReassignmentMigration);
  runPsql(scheduleCascadeMigration);
  runPsql(teacherClassAssignmentMigration);
  runPsql(staffHrMigration);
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
  runPsql(publishedGradeSnapshotsMigration);
  runPsql(academicTranscriptMigration);
  runPsql(teacherAcademicScopeMigration);
  runPsql(guardianManagementMigration);
  runPsql(staffDocumentsMigration);
  runPsql(staffLeaveBalancesMigration);
  runPsql(payrollMigration);
  runPsql(payrollVoidReplacementMigration);
  runPsql(payrollSegmentsMigration);
  runPsql(payrollDisableTaxMigration);
  runPsql(payrollRemoveTaxMetadataMigration);
  runPsql(payrollReportingMigration);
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

INSERT INTO auth.users(id) VALUES
  ('${authA}'),('${authB}'),('${authTeacher}'),('${authFinanceReader}'),('${authPayrollApprover}');
INSERT INTO public.users (id, email, full_name, auth_user_id) VALUES
  ('${userA}', 'a@example.test', 'User A', '${authA}'),
  ('${userB}', 'b@example.test', 'User B', '${authB}'),
  ('${teacherUser}', 'teacher@example.test', 'Teacher', '${authTeacher}'),
  ('${financeReaderUser}', 'finance@example.test', 'Finance Reader', '${authFinanceReader}'),
  ('${payrollApproverUser}', 'payroll-approver@example.test', 'Payroll Approver', '${authPayrollApprover}');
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

  // Apply after schools exist so this also verifies the backfill for existing
  // charts, not only the seed path for newly created schools.
  runPsql(paychanguClearingMigration);
  const clearingAccounts = runPsql(`
SELECT count(*) FILTER (WHERE system_key='paychangu_clearing')::text || ':' ||
       count(*) FILTER (WHERE system_key='mobile_money_clearing')::text
FROM public.school_chart_of_accounts WHERE school_id='${schoolA}';
`);
  assert.equal(clearingAccounts.split("\n").at(-1),"1:1",
    "PayChangu and mobile-money clearing accounts are seeded for existing schools");
  // Align the focused test schema with the current production role matrix and
  // effective-permission override semantics before exercising finance RLS.
  runPsql(`
ALTER TABLE public.school_memberships
  ADD COLUMN IF NOT EXISTS permissions_override text[];
CREATE OR REPLACE FUNCTION private.school_role_permissions(p_role text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $roles$
  SELECT CASE p_role
    WHEN 'school_owner' THEN ARRAY[
      'school:read','school:manage','users:manage','students:read','students:write',
      'attendance:read','attendance:write','academics:read','academics:write',
      'finance:read','finance:write','reports:read','notices:read','notices:write',
      'staff:read','staff:leave:request','staff:payroll:read','staff:payroll:manage',
      'staff:payroll:approve'
    ]::text[]
    WHEN 'school_admin' THEN ARRAY[
      'school:read','users:manage','students:read','students:write',
      'attendance:read','attendance:write','academics:read','academics:write',
      'finance:read','finance:write','reports:read','notices:read','notices:write',
      'staff:read','staff:leave:request','staff:payroll:read','staff:payroll:manage',
      'staff:payroll:approve'
    ]::text[]
    WHEN 'school_staff' THEN ARRAY[
      'school:read','students:read','students:write','attendance:read',
      'attendance:write','academics:read','finance:read','reports:read',
      'notices:read','staff:read','staff:leave:request'
    ]::text[]
    WHEN 'staff' THEN ARRAY[
      'school:read','students:read','students:write','attendance:read',
      'attendance:write','academics:read','finance:read','reports:read',
      'notices:read','staff:read','staff:leave:request'
    ]::text[]
    WHEN 'teacher' THEN ARRAY[
      'school:read','students:read','attendance:read','attendance:write',
      'academics:read','academics:write','notices:read','staff:read',
      'staff:leave:request'
    ]::text[]
    WHEN 'student' THEN ARRAY['portal:self:read']::text[]
    WHEN 'guardian' THEN ARRAY['portal:self:read']::text[]
    ELSE ARRAY[]::text[]
  END
$roles$;
CREATE OR REPLACE FUNCTION private.school_member_effective_permissions(p_school_id uuid,p_user_id uuid)
RETURNS text[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $effective$
DECLARE
  member_role text;
  member_override text[];
  role_permissions text[];
BEGIN
  IF p_school_id IS NULL OR p_user_id IS NULL THEN RETURN ARRAY[]::text[]; END IF;
  SELECT m.role,m.permissions_override INTO member_role,member_override
  FROM public.school_memberships m
  JOIN public.schools s ON s.id=m.school_id AND s.status='active'
  JOIN public.users u ON u.id=m.user_id AND u.status='active'
  WHERE m.school_id=p_school_id AND m.user_id=p_user_id AND m.status='active';
  IF member_role IS NULL THEN RETURN ARRAY[]::text[]; END IF;
  role_permissions := private.school_role_permissions(member_role);
  IF member_role='school_owner' OR member_override IS NULL THEN RETURN role_permissions; END IF;
  RETURN coalesce(ARRAY(
    SELECT permission FROM unnest(role_permissions) permission
    WHERE permission=ANY(member_override) ORDER BY permission
  ),ARRAY[]::text[]);
END;
$effective$;
`);
  runPsql(financeEntitlementBoundaryMigration);

  const teacherMembershipId = runPsql(`SELECT id FROM public.school_memberships WHERE school_id='${schoolA}' AND user_id='${teacherUser}';`).split("\n").at(-1);

  const unassignedTeacherVisibility = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT (SELECT count(*) FROM public.school_classes WHERE school_id='${schoolA}')::text
  || ':' || (SELECT count(*) FROM public.students WHERE school_id='${schoolA}')::text;
COMMIT;
`);
  assert.equal(unassignedTeacherVisibility.split("\n").at(-1),"0:0",
    "A teacher without class assignments must not see school-wide classes or students");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.set_school_class_teacher('${schoolA}','${yearA}','${classA}','${teacherMembershipId}',true);
COMMIT;
`, true);
  const selfAssignmentCount = runPsql(`SELECT count(*) FROM public.school_class_teacher_assignments WHERE school_id='${schoolA}';`);
  assert.equal(selfAssignmentCount.split("\n").at(-1),"0",
    "A teacher must not be able to assign themselves to a class");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.set_school_class_teacher('${schoolA}','${yearA}','${classA}','${teacherMembershipId}',true);
COMMIT;
`);

  const assignedTeacherVisibility = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT (SELECT count(*) FROM public.school_classes WHERE school_id='${schoolA}')::text
  || ':' || (SELECT count(*) FROM public.students WHERE school_id='${schoolA}')::text
  || ':' || (SELECT count(*) FROM public.get_my_teaching_classes('${schoolA}'))::text
  || ':' || (SELECT count(*) FROM public.get_student_attendance_register('${schoolA}','${classA}','2026-05-05'))::text;
COMMIT;
`);
  assert.equal(assignedTeacherVisibility.split("\n").at(-1),"1:1:1:1",
    "An assigned teacher should see only the assigned class, its enrolled students and its attendance register");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.set_school_class_teacher('${schoolA}','${yearA}','${classA}','${teacherMembershipId}',false);
COMMIT;
`);

  const unassignedAgainVisibility = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT (SELECT count(*) FROM public.school_classes WHERE school_id='${schoolA}')::text
  || ':' || (SELECT count(*) FROM public.students WHERE school_id='${schoolA}')::text;
COMMIT;
`);
  assert.equal(unassignedAgainVisibility.split("\n").at(-1),"0:0",
    "Removing a class assignment must immediately revoke that teacher's class and student visibility");

  runPsql(`UPDATE public.schools SET school_number='00000001' WHERE id='${schoolA}';`);
  const scheduleId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
INSERT INTO public.school_schedules(school_id,academic_year_id,name,schedule_type,effective_from,effective_to)
VALUES('${schoolA}','${yearA}','Teacher assignment test','class_timetable','2026-01-01','2026-12-31')
RETURNING id;
COMMIT;
`).split("\n").at(-1);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
INSERT INTO public.schedule_entries(
  school_id,schedule_id,class_id,day_of_week,start_time,end_time,subject,teacher_name,teacher_membership_id
) VALUES('${schoolA}','${scheduleId}','${classA}',1,'08:00','08:40','Mathematics','Teacher','${teacherMembershipId}');
COMMIT;
`);
  const timetableAssignment = runPsql(`
SELECT count(*) FROM public.school_class_teacher_assignments
WHERE school_id='${schoolA}' AND class_id='${classA}' AND membership_id='${teacherMembershipId}' AND status='active';
`);
  assert.equal(timetableAssignment.split("\n").at(-1),"1",
    "A linked teacher selected on a timetable entry must create a class assignment");

  const timetableTeacherVisibility = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT (SELECT count(*) FROM public.school_classes WHERE school_id='${schoolA}')::text
  || ':' || (SELECT count(*) FROM public.students WHERE school_id='${schoolA}')::text;
COMMIT;
`);
  assert.equal(timetableTeacherVisibility.split("\n").at(-1),"1:1",
    "A timetable-linked teacher must receive access only to the assigned class");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
DELETE FROM public.school_schedules WHERE id='${scheduleId}' AND school_id='${schoolA}';
SELECT public.set_school_class_teacher('${schoolA}','${yearA}','${classA}','${teacherMembershipId}',false);
COMMIT;
`);
  // Restore the intended assigned-teacher fixture for the remaining staff,
  // assessment and transcript integration checks.
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.set_school_class_teacher('${schoolA}','${yearA}','${classA}','${teacherMembershipId}',true);
COMMIT;
`);

  // Leave policies and balances must be tenant-scoped, reserve pending days,
  // deduct only approved paid leave, and reject requests above available balance.
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_staff_leave_policy(
  '${schoolA}','annual',true,true,10,'upfront',false,0,0,false,1,1
);
COMMIT;
`);
  const annualRequest = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.submit_staff_leave_request('${schoolA}','annual',current_date+10,current_date+11,'Family commitment');
COMMIT;
`).split("\n").at(-1);
  assert.match(annualRequest ?? "", /^[0-9a-f-]{36}$/i, "Staff member should be able to submit a paid leave request within balance");
  const reservedBalance = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT available::text || ':' || pending::text FROM public.get_my_staff_leave_balances('${schoolA}') WHERE leave_type='annual';
COMMIT;
`);
  assert.equal(reservedBalance.split("\n").at(-1),"8.00:2","Pending paid leave must reserve balance without being deducted as used");
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.review_staff_leave_request('${schoolA}','${annualRequest}','approved','Approved for testing');
COMMIT;
`);
  const approvedBalance = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT used::text || ':' || pending::text || ':' || available::text
FROM public.get_school_staff_leave_balances('${schoolA}')
WHERE membership_id='${teacherMembershipId}' AND leave_type='annual';
COMMIT;
`);
  assert.equal(approvedBalance.split("\n").at(-1),"2.00:0:8.00","Approval must write one leave debit and release the pending reservation");
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.submit_staff_leave_request('${schoolA}','unpaid',current_date+14,current_date+14,'Unpaid personal day');
COMMIT;
`);
  const unpaidRequest = runPsql(`SELECT id FROM public.school_staff_leave_requests WHERE school_id='${schoolA}' AND leave_type='unpaid' ORDER BY created_at DESC LIMIT 1;`).split("\n").at(-1);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.review_staff_leave_request('${schoolA}','${unpaidRequest}','approved',null);
COMMIT;
`);
  const unpaidBalance = runPsql(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${authA}',true); SELECT available::text FROM public.get_school_staff_leave_balances('${schoolA}') WHERE membership_id='${teacherMembershipId}' AND leave_type='annual'; COMMIT;`);
  assert.equal(unpaidBalance.split("\n").at(-1),"8.00","Unpaid leave must not consume paid leave entitlement");
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT public.submit_staff_leave_request('${schoolA}','annual',current_date+14,current_date+24,'Extended leave request');
COMMIT;
`, true);
  const legacyCrossYearRequest = runPsql(`
INSERT INTO public.school_staff_leave_requests(school_id,membership_id,leave_type,start_date,end_date,reason)
SELECT '${schoolA}',id,'annual',date_trunc('year',current_date)::date+interval '1 year - 1 day',(date_trunc('year',current_date)::date+interval '1 year - 1 day')::date+4,'Legacy cross-year pending request'
FROM public.school_memberships WHERE school_id='${schoolA}' AND user_id='${teacherUser}'
RETURNING id;
`).split("\n").at(-1);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.review_staff_leave_request('${schoolA}','${legacyCrossYearRequest}','approved',null);
COMMIT;
`, true);
  const legacyCrossYearStatus = runPsql(`SELECT status FROM public.school_staff_leave_requests WHERE id='${legacyCrossYearRequest}';`);
  assert.equal(legacyCrossYearStatus.split("\n").at(-1),"pending",
    "A legacy pending request that crosses leave years must not be approved into one year's balance");
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT * FROM public.get_school_staff_leave_balances('${schoolA}');
COMMIT;
`, true);
  // Keep the focused HR assertions isolated from the pre-existing staff HR tests below.
  runPsql(`DELETE FROM public.school_staff_leave_balance_transactions WHERE school_id='${schoolA}'; DELETE FROM public.school_staff_leave_requests WHERE school_id='${schoolA}';`);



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

  runPsql(`
INSERT INTO public.attendance_sessions (
  school_id,class_id,academic_year_id,attendance_date,status,marked_by
) VALUES (
  '${schoolA}','${classA}','${yearA}','2026-05-06','draft','${userA}'
);
INSERT INTO public.attendance_records (school_id,session_id,student_id,status,marked_by)
SELECT '${schoolA}',id,'${studentA}','present','${userA}'
FROM public.attendance_sessions
WHERE school_id='${schoolA}' AND class_id='${classA}' AND attendance_date='2026-05-06';
`);
  const submittedAttendanceReport = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT count(*)::text || ':' || sum(total_students)::text || ':' ||
  sum(absent_count)::text || ':' || sum(present_count)::text
FROM public.get_student_attendance_report(
  '${schoolA}','${classA}','2026-05-01','2026-05-31'
);
COMMIT;
`);
  assert.equal(submittedAttendanceReport.split("\n").at(-1),"2:2:2:0",
    "Attendance reports include submitted registers only and exclude saved drafts");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
DO $test$
DECLARE failure_message text;
BEGIN
  BEGIN
    PERFORM * FROM public.get_student_attendance_report(
      '${schoolA}','${classA}','2026-05-01','2026-05-31'
    );
    RAISE EXCEPTION 'cross-school attendance report access was unexpectedly allowed';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS failure_message = MESSAGE_TEXT;
    IF failure_message NOT ILIKE '%permission%' THEN RAISE; END IF;
  END;
END
$test$;
COMMIT;
`);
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

  // Exercise the complete accrual accounting lifecycle on PostgreSQL. The
  // database is disposable CI infrastructure, so this fixture is isolated
  // from all live school records.
  runPsql(`
INSERT INTO public.fee_packages(
  id,school_id,academic_year_id,name,created_by
) VALUES (
  '75000000-0000-4000-8000-000000000001','${schoolA}','${yearA}',
  'Accounting lifecycle test','${userA}'
);
INSERT INTO public.fee_package_items(
  id,school_id,package_id,category_id,name,amount,is_mandatory,position
) VALUES (
  '76000000-0000-4000-8000-000000000001','${schoolA}',
  '75000000-0000-4000-8000-000000000001',
  '66000000-0000-4000-8000-000000000001','Test tuition',10000,true,0
);
INSERT INTO public.student_fee_charges(
  id,school_id,student_id,academic_year_id,class_id,package_id,package_item_id,
  category_id,description,amount,currency_code,created_by
) VALUES (
  '77000000-0000-4000-8000-000000000001','${schoolA}','${studentA}','${yearA}','${classA}',
  '75000000-0000-4000-8000-000000000001','76000000-0000-4000-8000-000000000001',
  '66000000-0000-4000-8000-000000000001','Accounting lifecycle test',10000,'MWK','${userA}'
);
INSERT INTO public.fee_payments(
  id,school_id,receipt_number,amount,currency_code,payment_method,status,payer_name,
  paid_at,recorded_by,account_student_id,account_academic_year_id
) VALUES (
  '78000000-0000-4000-8000-000000000001','${schoolA}','TEST-ACCOUNTING-RECEIPT-001',
  5000,'MWK','cash','confirmed','Accounting test payer',now(),'${userA}','${studentA}','${yearA}'
);
INSERT INTO public.fee_payments(
  id,school_id,receipt_number,amount,currency_code,payment_method,status,payer_name,
  paid_at,recorded_by,account_student_id,account_academic_year_id
) VALUES (
  '78000000-0000-4000-8000-000000000002','${schoolA}','TEST-ACCOUNTING-PAYCHANGU-001',
  5000,'MWK','paychangu','confirmed','Online accounting test payer',now(),'${userA}','${studentA}','${yearA}'
);
`);

  const accountingPeriodId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT (public.create_school_financial_period(
  '${schoolA}','Accounting lifecycle test',current_date-10,current_date+10
)->>'id');
COMMIT;
`).split("\n").at(-1);
  assert.match(accountingPeriodId ?? "", /^[0-9a-f-]{36}$/i,
    "Finance writer can create an open period for the accounting lifecycle");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.set_fee_category_income_account(
  '${schoolA}','66000000-0000-4000-8000-000000000001',
  (SELECT id FROM public.school_chart_of_accounts
    WHERE school_id='${schoolA}' AND system_key='tuition_fee_income')
);
COMMIT;
`);

  const chargePost = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT (public.post_student_fee_charge(
  '${schoolA}','77000000-0000-4000-8000-000000000001',
  '${accountingPeriodId}',current_date
)->>'alreadyPosted');
COMMIT;
`);
  assert.equal(chargePost.split("\n").at(-1),"false",
    "A fee charge posts a first balanced receivable and income journal");

  const chargePostRetry = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT (public.post_student_fee_charge(
  '${schoolA}','77000000-0000-4000-8000-000000000001',
  '${accountingPeriodId}',current_date
)->>'alreadyPosted');
COMMIT;
`);
  assert.equal(chargePostRetry.split("\n").at(-1),"true",
    "Retrying a fee charge posting is idempotent");

  const receiptPost = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT (public.allocate_and_post_fee_receipt(
  '${schoolA}','78000000-0000-4000-8000-000000000001',
  '${accountingPeriodId}',
  (SELECT id FROM public.school_chart_of_accounts
    WHERE school_id='${schoolA}' AND system_key='cash_on_hand'),
  current_date,
  '[{"chargeId":"77000000-0000-4000-8000-000000000001","amount":5000}]'::jsonb
)->>'alreadyPosted');
COMMIT;
`);
  assert.equal(receiptPost.split("\n").at(-1),"false",
    "A fully allocated receipt posts against student receivables");

  const receiptPostRetry = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT (public.allocate_and_post_fee_receipt(
  '${schoolA}','78000000-0000-4000-8000-000000000001',
  '${accountingPeriodId}',
  (SELECT id FROM public.school_chart_of_accounts
    WHERE school_id='${schoolA}' AND system_key='cash_on_hand'),
  current_date,
  '[{"chargeId":"77000000-0000-4000-8000-000000000001","amount":5000}]'::jsonb
)->>'alreadyPosted');
COMMIT;
`);
  assert.equal(receiptPostRetry.split("\n").at(-1),"true",
    "Retrying an already allocated receipt does not create a duplicate journal");

  const payChanguReceiptPost = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT (public.allocate_and_post_fee_receipt(
  '${schoolA}','78000000-0000-4000-8000-000000000002',
  '${accountingPeriodId}',
  (SELECT id FROM public.school_chart_of_accounts
    WHERE school_id='${schoolA}' AND system_key='paychangu_clearing'),
  current_date,
  '[{"chargeId":"77000000-0000-4000-8000-000000000001","amount":5000}]'::jsonb
)->>'alreadyPosted');
COMMIT;
`);
  assert.equal(payChanguReceiptPost.split("\n").at(-1),"false",
    "A PayChangu-confirmed fee receipt posts to the dedicated clearing account");

  const payChanguReceiptRetry = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT (public.allocate_and_post_fee_receipt(
  '${schoolA}','78000000-0000-4000-8000-000000000002',
  '${accountingPeriodId}',
  (SELECT id FROM public.school_chart_of_accounts
    WHERE school_id='${schoolA}' AND system_key='paychangu_clearing'),
  current_date,
  '[{"chargeId":"77000000-0000-4000-8000-000000000001","amount":5000}]'::jsonb
)->>'alreadyPosted');
COMMIT;
`);
  assert.equal(payChanguReceiptRetry.split("\n").at(-1),"true",
    "Retrying a PayChangu receipt does not create a duplicate journal");

  runPsql(`
BEGIN;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
UPDATE public.fee_payments
SET status='reversed',reversed_by='${userA}',reversed_at=now(),
  reversal_reason='Accounting lifecycle reversal test'
WHERE id='78000000-0000-4000-8000-000000000002'
  AND school_id='${schoolA}';
COMMIT;
`);

  const accountingJournalSummary = runPsql(`
SELECT count(*)::text || ':' ||
  count(*) FILTER (WHERE source_type='fee_charge')::text || ':' ||
  count(*) FILTER (WHERE source_type='fee_payment')::text || ':' ||
  count(*) FILTER (WHERE source_type='reversal')::text || ':' ||
  coalesce(sum(total_debit),0)::numeric(16,2)::text || ':' ||
  coalesce(sum(total_credit),0)::numeric(16,2)::text
FROM public.school_finance_journal_entries
WHERE school_id='${schoolA}' AND financial_period_id='${accountingPeriodId}';
`);
  assert.equal(accountingJournalSummary.split("\n").at(-1),"4:1:2:1:25000.00:25000.00",
    "Charge, cash receipt, PayChangu receipt and reversal journals are all balanced and preserved");

  const accountingReversalLink = runPsql(`
SELECT count(*)::text
FROM public.school_finance_journal_entries reversal
JOIN public.school_finance_journal_entries original
  ON original.school_id=reversal.school_id AND original.id=reversal.reversal_of_id
WHERE reversal.school_id='${schoolA}' AND reversal.source_type='reversal'
  AND original.source_type='fee_payment'
  AND reversal.total_debit=original.total_credit
  AND reversal.total_credit=original.total_debit;
`);
  assert.equal(accountingReversalLink.split("\n").at(-1),"1",
    "The receipt reversal is linked to the original and exactly swaps its debit and credit totals");

  runPsql(`
BEGIN;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
UPDATE public.fee_payments SET status='reversed'
WHERE id='78000000-0000-4000-8000-000000000002' AND school_id='${schoolA}';
COMMIT;
`);
  const reversalCount = runPsql(`
SELECT count(*)::text FROM public.school_finance_journal_entries
WHERE school_id='${schoolA}' AND source_type='reversal'
  AND source_id=(SELECT id FROM public.school_finance_journal_entries
    WHERE school_id='${schoolA}' AND source_type='fee_payment'
      AND source_id='78000000-0000-4000-8000-000000000002');
`);
  assert.equal(reversalCount.split("\n").at(-1),"1",
    "Repeated status updates cannot create a second receipt reversal");

  // Legacy invoice creation and issuing are retired at the database boundary too.
  const legacyInvoicePrivileges = runPsql(`
SELECT has_function_privilege('authenticated',
  'public.create_fee_invoice_draft(uuid,uuid,uuid,date,text,jsonb)','EXECUTE')::text
  || ':' ||
  has_function_privilege('authenticated',
  'public.issue_fee_invoice(uuid,uuid)','EXECUTE')::text
  || ':' ||
  has_function_privilege('service_role',
  'public.create_fee_invoice_draft(uuid,uuid,uuid,date,text,jsonb)','EXECUTE')::text
  || ':' ||
  has_function_privilege('service_role',
  'public.issue_fee_invoice(uuid,uuid)','EXECUTE')::text;
`);
  assert.equal(legacyInvoicePrivileges,"false:false:false:false",
    "Authenticated clients must not bypass the retired invoice API through direct RPC calls");

  // Basic/manual finance access must remain usable without an advanced ledger period.
  const basicStudent = "30000000-0000-4000-8000-000000000099";
  const yearB = "50000000-0000-4000-8000-000000000002";
  const classB = "60000000-0000-4000-8000-000000000002";
  const categoryB = "66000000-0000-4000-8000-000000000002";
  runPsql(`
INSERT INTO public.academic_years(id,school_id,name,starts_on,ends_on,status)
VALUES ('${yearB}','${schoolB}','2027','2027-01-01','2027-12-31','active');
INSERT INTO public.school_classes(id,school_id,academic_year_id,name)
VALUES ('${classB}','${schoolB}','${yearB}','Basic Standard 1');
INSERT INTO public.students(id,school_id,admission_number,first_name,last_name)
VALUES ('${basicStudent}','${schoolB}','B-MANUAL-001','Basic','Manual');
INSERT INTO public.fee_categories(id,school_id,code,name,created_by)
VALUES ('${categoryB}','${schoolB}','TUI-B','Basic tuition','${userB}');
INSERT INTO public.class_enrolments(school_id,student_id,class_id,academic_year_id,start_date,status)
VALUES ('${schoolB}','${basicStudent}','${classB}','${yearB}','2027-01-01','active');
`);

  const basicPermissionState = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT private.has_school_permission('${schoolB}','finance:write')::text || ':' ||
  private.has_school_manual_finance_permission('${schoolB}','finance:write')::text;
COMMIT;
`);
  assert.equal(basicPermissionState.split("\n").at(-1),"false:true",
    "Basic manual-finance entitlement must not grant advanced finance permission");

  const basicPackage = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT public.create_class_fee_package(
  '${schoolB}','${yearB}',null,'${classB}','Basic plan fee package',current_date+30,
  '[{"categoryId":"${categoryB}","name":"Tuition","amount":10000,"isMandatory":true}]'::jsonb
)->>'package_id';
COMMIT;
`).split("\n").at(-1);
  assert.match(basicPackage ?? "", /^[0-9a-f-]{36}$/i,
    "Basic schools can still create fee packages for manual student-account recording");

  const basicPaymentId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT public.record_fee_account_payment(
  '${schoolB}','${basicStudent}','${yearB}',5000,'cash',
  'BASIC-MANUAL-001','Basic test payer',now(),'Manual recording without a ledger period'
)->>'payment_id';
COMMIT;
`).split("\n").at(-1);
  assert.match(basicPaymentId ?? "", /^[0-9a-f-]{36}$/i,
    "Basic manual payment recording must not require an advanced financial period");

  const basicManualVisibility = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT
  (SELECT count(*) FROM public.fee_payments WHERE school_id='${schoolB}' AND id='${basicPaymentId}')::text || ':' ||
  (SELECT count(*) FROM public.student_fee_charges WHERE school_id='${schoolB}' AND student_id='${basicStudent}' AND category_id='${categoryB}')::text || ':' ||
  (SELECT count(*) FROM public.student_fee_account_balances
   WHERE school_id='${schoolB}' AND student_id='${basicStudent}'
     AND charged_total=10000 AND paid_total=5000 AND outstanding_balance=5000)::text || ':' ||
  (SELECT count(*) FROM public.fee_categories WHERE school_id='${schoolB}' AND id='${categoryB}')::text || ':' ||
  (SELECT count(*) FROM public.fee_packages WHERE school_id='${schoolB}' AND id='${basicPackage}')::text || ':' ||
  (SELECT count(*) FROM public.fee_package_items WHERE school_id='${schoolB}' AND package_id='${basicPackage}')::text || ':' ||
  (SELECT count(*) FROM public.school_chart_of_accounts WHERE school_id='${schoolB}')::text || ':' ||
  (SELECT count(*) FROM public.school_finance_trial_balance WHERE school_id='${schoolB}')::text || ':' ||
  (SELECT count(*) FROM public.school_financial_periods WHERE school_id='${schoolB}')::text;
COMMIT;
`);
  assert.equal(basicManualVisibility.split("\n").at(-1),"1:1:1:1:1:1:0:0:0",
    "Basic users can read fee payments and charges but cannot read the advanced ledger or periods");

  const basicAdvancedPeriodAttempt = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT public.create_school_financial_period(
  '${schoolB}','Basic must not create an advanced period',current_date-1,current_date+30
);
COMMIT;
`,true);
  assert.match(basicAdvancedPeriodAttempt,/permission to manage financial periods/i,
    "Basic manual-finance access must not permit direct advanced period creation");

  const basicAdvancedJournalAttempt = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT public.post_school_finance_journal(
  '${schoolB}',gen_random_uuid(),current_date,'Basic direct journal bypass','manual',null,
  'basic-direct-journal-001',
  '[{"accountId":"40000000-0000-4000-8000-000000000001","debit":100,"credit":0},
    {"accountId":"50000000-0000-4000-8000-000000000001","debit":0,"credit":100}]'::jsonb
);
COMMIT;
`,true);
  assert.match(basicAdvancedJournalAttempt,/permission to post school journal entries/i,
    "Basic users cannot bypass the full-finance entitlement through direct journal RPCs");

  // Remove only the disposable Basic-plan fixture so later tenant tests remain isolated.
  runPsql(`
DELETE FROM public.fee_payment_account_allocations
WHERE school_id='${schoolB}' AND payment_id='${basicPaymentId}';
DELETE FROM public.fee_payments WHERE school_id='${schoolB}' AND id='${basicPaymentId}';
DELETE FROM public.student_fee_charges
WHERE school_id='${schoolB}' AND student_id='${basicStudent}' AND category_id='${categoryB}';
DELETE FROM public.fee_package_items WHERE school_id='${schoolB}' AND package_id='${basicPackage}';
DELETE FROM public.fee_packages WHERE school_id='${schoolB}' AND id='${basicPackage}';
DELETE FROM public.class_enrolments
WHERE school_id='${schoolB}' AND student_id='${basicStudent}' AND class_id='${classB}';
DELETE FROM public.fee_categories WHERE school_id='${schoolB}' AND id='${categoryB}';
DELETE FROM public.school_classes WHERE school_id='${schoolB}' AND id='${classB}';
DELETE FROM public.academic_years WHERE school_id='${schoolB}' AND id='${yearB}';
DELETE FROM public.students WHERE school_id='${schoolB}' AND id='${basicStudent}';
`);

  const visibleToA = runPsql(`
BEGIN;
SET LOCAL ROLE ${role};
SELECT set_config('app.user_id', '${userA}', true);
SELECT set_config('app.school_id', '${schoolA}', true);
SELECT string_agg(admission_number, ',' ORDER BY admission_number) FROM public.students;
COMMIT;
`);
  assert.equal(visibleToA.split("\n").at(-1), `ADM-${new Date().getUTCFullYear()}-000001`, "School A must not see School B's student");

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
  assert.equal(adminVisible.split("\n").at(-1), `ADM-${new Date().getUTCFullYear()}-000001,ADM-${new Date().getUTCFullYear()}-000002`, "School admin must see only their school's students");

  const otherSchoolVisible = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authB}', true);
SELECT string_agg(admission_number, ',' ORDER BY admission_number) FROM public.students;
COMMIT;
`);
  assert.equal(otherSchoolVisible.split("\n").at(-1), `ADM-${new Date().getUTCFullYear()}-000001`, "School B admin must not see School A students");

  const teacherVisible = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authTeacher}', true);
SELECT count(*) FROM public.students;
COMMIT;
`);
  assert.equal(teacherVisible.split("\n").at(-1), "1", "Teachers must see only the student in their assigned class");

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
  id, school_id, student_id, academic_year_id, invoice_number, issue_date, due_date, currency_code, created_by
) VALUES (
  '${invoiceA}', '${schoolA}', '${studentA}', '${yearA}', 'INV-2026-001',
  '2026-05-01', '2026-06-30', 'MWK', '${userA}'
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
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SET LOCAL ROLE authenticated;
SELECT public.review_fee_adjustment('${schoolA}', '${adjustmentA}', 'approved', 'Verified by finance');
RESET ROLE;
-- Test setup runs as the database owner; app roles are separately verified as unable to issue invoices.
SELECT public.issue_fee_invoice('${schoolA}', '${invoiceA}');
SET LOCAL ROLE authenticated;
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
INSERT INTO public.fee_payments(
  school_id,receipt_number,amount,currency_code,payment_method,status,payer_name,
  paid_at,recorded_by,reversed_by,reversed_at,reversal_reason
) VALUES (
  '${schoolA}','EDU-2026-00999999',1234,'MWK','cash','reversed','Report test payer',
  '2026-05-15 10:00:00+02','${userA}','${userA}','2026-05-16 10:00:00+02','Report test reversal'
);
`);

  const feeCollectionReportTotals = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authFinanceReader}',true);
SELECT coalesce(sum(confirmed_count),0)::text || ':' ||
  coalesce(sum(confirmed_amount),0)::text || ':' ||
  coalesce(sum(reversed_count),0)::text || ':' ||
  coalesce(sum(reversed_amount),0)::text
FROM public.get_school_fee_collection_report(
  '${schoolA}','2026-01-01','2026-12-31'
);
COMMIT;
`);
  const sourceFeeCollectionTotals = runPsql(`
SELECT count(*) FILTER (WHERE status='confirmed')::text || ':' ||
  coalesce(sum(amount) FILTER (WHERE status='confirmed'),0)::text || ':' ||
  count(*) FILTER (WHERE status='reversed')::text || ':' ||
  coalesce(sum(amount) FILTER (WHERE status='reversed'),0)::text
FROM public.fee_payments
WHERE school_id='${schoolA}' AND paid_at::date BETWEEN '2026-01-01' AND '2026-12-31';
`);
  assert.equal(feeCollectionReportTotals.split("\n").at(-1),sourceFeeCollectionTotals.split("\n").at(-1),
    "Fee collection report totals must reconcile to the underlying payment ledger");
  assert.match(feeCollectionReportTotals.split("\n").at(-1) ?? "", /:1:1234\.00$/,
    "Reversed receipts must be reported separately and excluded from confirmed collections");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
DO $test$
DECLARE failure_message text;
BEGIN
  BEGIN
    PERFORM * FROM public.get_school_fee_collection_report(
      '${schoolA}','2026-01-01','2026-12-31'
    );
    RAISE EXCEPTION 'cross-school fee report access was unexpectedly allowed';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS failure_message = MESSAGE_TEXT;
    IF failure_message NOT ILIKE '%permission%' THEN RAISE; END IF;
  END;
END
$test$;
COMMIT;
`);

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

  const schoolAInvoiceCount = runPsql(`
SELECT count(*) FROM public.student_invoices WHERE school_id='${schoolA}';
`);
  const financeReaderInvoices = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authFinanceReader}', true);
SELECT count(*) FROM public.student_invoices;
COMMIT;
`);
  assert.equal(financeReaderInvoices.split("\n").at(-1), schoolAInvoiceCount.split("\n").at(-1),
    "Finance-read staff can view every invoice belonging to their school");

  const financeReaderInvoiceBalance = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authFinanceReader}', true);
SELECT round(invoice_total)::text || ':' || round(paid_total)::text || ':' || round(outstanding_balance)::text
FROM public.student_invoice_balances
WHERE school_id='${schoolA}' AND invoice_id='${invoiceA}';
COMMIT;
`);
  assert.equal(financeReaderInvoiceBalance.split("\n").at(-1), "45000:45000:0",
    "Manual-finance invoice readers must see approved adjustments and the fully settled historical balance");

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

  const gradeBandId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_grade_band('${schoolA}',null,'A','Excellent',80,100,1,'Top performance');
COMMIT;
`).split("\n").at(-1);
  assert.match(gradeBandId ?? "", /^[0-9a-f-]{36}$/i,
    "A school can configure its grading scale before publishing results");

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
SELECT public.save_school_grade_band('${schoolA}','${gradeBandId}','A','Excellent',90,100,1,'Revised grading range');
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
  assert.equal(gradeBandList.split("\n").at(-1), "A:90.00:100.00",
    "School grading bands can be configured and read by academic staff");
  const publishedGradeSnapshot = runPsql(`
SELECT coalesce(grade_code_snapshot,'<none>') || ':' || grade_snapshot_recorded::text
FROM public.school_assessment_scores
WHERE school_id='${schoolA}' AND assessment_id='${assessmentId}' AND student_id='${studentA}';
`);
  assert.equal(publishedGradeSnapshot.split("\n").at(-1), "A:true",
    "Changing a grading band after publication must not rewrite the grade already awarded");

  const studentTranscript = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT assessment_title || ':' || marks::text || ':' || percentage::text || ':' || grade_code || ':' || score_status
FROM public.get_student_academic_transcript('${schoolA}','${studentA}','${yearA}','${termA}');
COMMIT;
`);
  assert.equal(studentTranscript.split("\n").at(-1), "Term 1 English Test:80.00:80.0:A:scored",
    "The student transcript returns published results with the grade snapshot awarded at publication");

  const transcriptPermissionDenied = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
DO $test$
DECLARE failure_message text;
BEGIN
  BEGIN
    PERFORM * FROM public.get_student_academic_transcript('${schoolA}','${studentA}',null,null);
    RAISE EXCEPTION 'cross-school transcript access was unexpectedly allowed';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS failure_message = MESSAGE_TEXT;
    IF failure_message NOT ILIKE '%permission%' THEN RAISE; END IF;
  END;
END
$test$;
SELECT 'denied';
COMMIT;
`);
  assert.equal(transcriptPermissionDenied.split("\n").at(-1), "denied",
    "Transcript access is restricted to users with academic-read permission in the same school");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_grade_band('${schoolA}',null,'B','Very good',95,98,2,'Overlaps A');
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

  const transcriptUnpublishedExcluded = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT count(*)::text FROM public.get_student_academic_transcript('${schoolA}','${studentA}',null,null)
WHERE assessment_title='Incomplete English Test';
COMMIT;
`);
  assert.equal(transcriptUnpublishedExcluded.split("\n").at(-1), "0",
    "Draft and unpublished assessments never appear in the academic transcript");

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
  // Payroll is private to designated school managers. Compensation and payslips
  // are snapshotted into a monthly run and require a second authorised approver.
  runPsql(`
INSERT INTO public.school_memberships (school_id,user_id,role,status)
VALUES ('${schoolA}','${payrollApproverUser}','school_admin','active');
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_staff_compensation('${schoolA}','${teacherMembership}','400000','2026-01-01',null);
SELECT public.save_school_staff_pay_item('${schoolA}','${teacherMembership}',null,'Housing allowance','allowance',50000,'2026-01-01',null,true);
SELECT public.save_school_staff_pay_item('${schoolA}','${teacherMembership}',null,'Staff loan','employee_deduction',10000,'2026-01-01',null,true);
SELECT public.save_school_staff_pay_item('${schoolA}','${teacherMembership}',null,'Employer pension top-up','employer_contribution',20000,'2026-01-01',null,true);
COMMIT;
`);
  const payrollSalary = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT monthly_basic_salary::text FROM public.get_school_payroll_staff('${schoolA}')
WHERE membership_id='${teacherMembership}';
COMMIT;
`);
  assert.equal(payrollSalary.split("\n").at(-1),"400000.00","Payroll managers can view the configured monthly salary");
  const payrollRunId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.create_school_payroll_run('${schoolA}','2026-06-01');
COMMIT;
`).split("\n").at(-1);
  assert.match(payrollRunId ?? "", /^[0-9a-f-]{36}$/i,"Payroll manager can create a monthly draft");
  const payslipValues = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT basic_salary::text || ':' || allowances::text || ':' || gross_pay::text || ':' || taxable_pay::text || ':' ||
  paye::text || ':' || employee_deductions::text || ':' || employer_contributions::text || ':' || net_pay::text
FROM public.get_school_payroll_run_lines('${schoolA}','${payrollRunId}')
WHERE membership_id='${teacherMembership}';
COMMIT;
`);
  assert.equal(payslipValues.split("\n").at(-1),"400000.00:50000.00:450000.00:0.00:0.00:10000.00:20000.00:440000.00",
    "Gross pay, employee deductions, employer contributions and net pay are snapshotted without automatic tax withholding");
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.approve_school_payroll_run('${schoolA}','${payrollRunId}');
COMMIT;
`,true);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authPayrollApprover}',true);
SELECT public.approve_school_payroll_run('${schoolA}','${payrollRunId}');
COMMIT;
`);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.mark_school_payroll_run_paid('${schoolA}','${payrollRunId}','TEST-PAYROLL-REF');
COMMIT;
`);
  const paidPayroll = runPsql(`
SELECT status || ':' || payment_reference FROM public.school_payroll_runs
WHERE school_id='${schoolA}' AND id='${payrollRunId}';
`);
  assert.equal(paidPayroll.split("\n").at(-1),"paid:TEST-PAYROLL-REF","Approved payroll can be marked paid with an auditable reference");

  const payrollReport = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT period_start::text || ':' || period_end::text || ':' || run_status || ':' ||
  currency || ':' || employee_count::text || ':' || total_gross::text || ':' ||
  total_employee_deductions::text || ':' || total_employer_contributions::text || ':' ||
  total_net::text
FROM public.get_school_payroll_report('${schoolA}','2026-06-01','2026-06-30');
COMMIT;
`);
  const payrollReportSource = runPsql(`
SELECT period_start::text || ':' || period_end::text || ':' || status || ':' ||
  currency || ':' || employee_count::text || ':' || total_gross::text || ':' ||
  total_employee_deductions::text || ':' || total_employer_contributions::text || ':' ||
  total_net::text
FROM public.school_payroll_runs
WHERE school_id='${schoolA}' AND period_start='2026-06-01';
`);
  assert.equal(payrollReport.split("\n").at(-1),payrollReportSource.split("\n").at(-1),
    "Aggregated payroll report totals reconcile to the authorised payroll run ledger");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
DO $test$
DECLARE failure_message text;
BEGIN
  BEGIN
    PERFORM * FROM public.get_school_payroll_report(
      '${schoolA}','2026-06-01','2026-06-30'
    );
    RAISE EXCEPTION 'cross-school payroll report access was unexpectedly allowed';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS failure_message = MESSAGE_TEXT;
    IF failure_message NOT ILIKE '%permission%' THEN RAISE; END IF;
  END;
END
$test$;
COMMIT;
`);
  const voidedJulyRun = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.create_school_payroll_run('${schoolA}','2026-07-01');
COMMIT;
`).split("\n").at(-1);
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.void_school_payroll_run('${schoolA}','${voidedJulyRun}','Correction before approval');
COMMIT;
`);
  const replacementJulyRun = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.create_school_payroll_run('${schoolA}','2026-07-01');
COMMIT;
`).split("\n").at(-1);
  assert.match(replacementJulyRun ?? "", /^[0-9a-f-]{36}$/i,
    "A voided draft can be replaced for the same month");
  const activeJulyRuns = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT count(*) FROM public.get_school_payroll_runs('${schoolA}')
WHERE period_start='2026-07-01' AND status<>'void';
COMMIT;
`);
  assert.equal(activeJulyRuns.split("\n").at(-1),"1",
    "Only one non-void payroll run can exist for a school and month");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_staff_compensation('${schoolA}','${teacherMembership}','450000','2026-07-01',null);
COMMIT;
`);
  const salaryHistory = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT string_agg(monthly_basic_salary::text || ':' || effective_from::text || ':' || coalesce(effective_to::text,'open'),',' ORDER BY effective_from DESC)
FROM public.get_school_staff_compensation_history('${schoolA}','${teacherMembership}');
COMMIT;
`);
  assert.equal(salaryHistory.split("\n").at(-1),"450000.00:2026-07-01:open,400000.00:2026-01-01:2026-06-30",
    "A new effective-dated salary closes the previous rate without erasing history");
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.save_school_staff_compensation('${schoolA}','${teacherMembership}','500000','2026-08-16',null);
SELECT public.save_school_staff_profile('${schoolA}','${teacherMembership}','T-001','Mathematics Teacher','Academics','full_time','ended','2025-01-01','2026-08-20');
COMMIT;
`);
  const finalPayRunId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.create_school_payroll_run('${schoolA}','2026-08-01');
COMMIT;
`).split("\n").at(-1);
  const finalPay = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT basic_salary::text || ':' || taxable_pay::text || ':' || paye::text || ':' || net_pay::text
FROM public.get_school_payroll_run_lines('${schoolA}','${finalPayRunId}')
WHERE membership_id='${teacherMembership}';
COMMIT;
`);
  assert.equal(finalPay.split("\n").at(-1),"298387.10:0.00:0.00:324193.55",
    "Payroll sums salary segments and prorated pay items for an ended employee without automatic tax withholding");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT count(*) FROM public.get_school_payroll_staff('${schoolB}');
COMMIT;
`,true);

  const payrollTableGrants = runPsql(`
SELECT has_table_privilege('authenticated','public.school_staff_compensation','SELECT')::text || ':' ||
  has_table_privilege('authenticated','public.school_staff_pay_items','SELECT')::text || ':' ||
  has_table_privilege('authenticated','public.school_payroll_runs','SELECT')::text || ':' ||
  has_table_privilege('authenticated','public.school_payroll_run_lines','SELECT')::text;
`);
  assert.equal(payrollTableGrants.split("\n").at(-1),"false:false:false:false",
    "Browser roles must use finance RPCs rather than direct payroll-table reads");

  const payrollTaxMetadata = runPsql(`
SELECT (to_regclass('public.payroll_statutory_rules') IS NULL)::text || ':' ||
  (NOT EXISTS(SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='school_staff_pay_items' AND column_name='taxable'))::text;
`);
  assert.equal(payrollTaxMetadata.split("\n").at(-1),"true:true",
    "Automatic tax rules and per-item taxable metadata are removed");

  const legacyPayeFunction = runPsql(`
SELECT (to_regprocedure('private.calculate_malawi_monthly_paye(numeric,date)') IS NULL)::text;
`);
  assert.equal(legacyPayeFunction.split("\n").at(-1),"true",
    "The legacy automatic PAYE calculator is no longer installed");
  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authTeacher}',true);
SELECT count(*) FROM public.get_school_payroll_staff('${schoolA}');
COMMIT;
`,true);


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

  const receiptVisibleToFinanceReader = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authFinanceReader}',true);
SELECT public.get_fee_payment_receipt(
  '${schoolA}','74000000-0000-4000-8000-000000000001'
)->>'receiptNumber';
COMMIT;
`);
  assert.equal(receiptVisibleToFinanceReader.split("\n").at(-1), "PARENT-RCP-001",
    "A finance reader can retrieve the detailed receipt through the permission-checked RPC");

  const receiptAllocations = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authFinanceReader}',true);
SELECT jsonb_array_length(public.get_fee_payment_receipt(
  '${schoolA}','74000000-0000-4000-8000-000000000001'
)->'allocations')::text;
COMMIT;
`);
  assert.equal(receiptAllocations.split("\n").at(-1), "1",
    "Receipt details include the invoice allocation and student association");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authB}',true);
SELECT public.get_fee_payment_receipt(
  '${schoolA}','74000000-0000-4000-8000-000000000001'
);
COMMIT;
`, true);

  const reversedPayment = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.reverse_fee_payment(
  '${schoolA}','74000000-0000-4000-8000-000000000001',
  'Duplicate receipt entered in error'
)->>'status';
COMMIT;
`);
  assert.equal(reversedPayment.split("\n").at(-1), "reversed",
    "An authorised finance writer can reverse a confirmed receipt with a reason");

  const reversedBalance = runPsql(`
SELECT paid_total::text || ':' || outstanding_balance::text
FROM public.student_invoice_balances
WHERE invoice_id='71000000-0000-4000-8000-000000000001';
`);
  assert.equal(reversedBalance.split("\n").at(-1), "0.00:95000.00",
    "Reversing a receipt removes its confirmed allocation from the derived invoice balance");

  const preservedAllocation = runPsql(`
SELECT count(*)::text FROM public.fee_payment_allocations
WHERE payment_id='74000000-0000-4000-8000-000000000001';
`);
  assert.equal(preservedAllocation.split("\n").at(-1), "1",
    "Reversal preserves the original payment allocation for the audit trail");

  const reversedReceipt = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authFinanceReader}',true);
SELECT (public.get_fee_payment_receipt(
  '${schoolA}','74000000-0000-4000-8000-000000000001'
)->>'status') || ':' || (public.get_fee_payment_receipt(
  '${schoolA}','74000000-0000-4000-8000-000000000001'
)->>'reversalReason');
COMMIT;
`);
  assert.equal(reversedReceipt.split("\n").at(-1), "reversed:Duplicate receipt entered in error",
    "The original receipt remains retrievable with its reversal reason");

  const reversalAudit = runPsql(`
SELECT count(*)::text FROM public.audit_events
WHERE school_id='${schoolA}' AND action='finance.fee_payment.reversed'
  AND entity_type='fee_payment'
  AND entity_id='74000000-0000-4000-8000-000000000001'
  AND actor_user_id='${userA}';
`);
  assert.equal(reversalAudit.split("\n").at(-1), "1",
    "Every reversal writes an audit event identifying the actor and payment");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
SELECT public.reverse_fee_payment(
  '${schoolA}','74000000-0000-4000-8000-000000000001','Second reversal'
);
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authFinanceReader}',true);
SELECT public.reverse_fee_payment(
  '${schoolA}','74000000-0000-4000-8000-000000000001','Reader cannot reverse'
);
COMMIT;
`, true);

  const importPayload = `jsonb_build_object(
    'first_name','Bulk','last_name','Import','date_of_birth','2017-06-10',
    'admission_date','2026-05-06','student_phone','+265888000222'
  )`;
  const firstImport = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
WITH imported AS (
  SELECT public.register_student_import_row('${schoolA}',${importPayload}) AS result
)
SELECT (result->>'already_registered') || ':' || (result->>'student_id') FROM imported;
COMMIT;
`);
  const firstImportParts = firstImport.split("\n").at(-1)?.split(":") ?? [];
  assert.equal(firstImportParts[0],"false","First import request should register a new student");
  const secondImport = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','${authA}',true);
WITH imported AS (
  SELECT public.register_student_import_row('${schoolA}',${importPayload}) AS result
)
SELECT (result->>'already_registered') || ':' || (result->>'student_id') FROM imported;
COMMIT;
`);
  const secondImportParts = secondImport.split("\n").at(-1)?.split(":") ?? [];
  assert.equal(secondImportParts[0],"true","Retrying a committed row should return its existing student");
  assert.equal(secondImportParts[1],firstImportParts[1],"A retry must return the same student ID");
  const importCount = runPsql(`SELECT count(*) FROM public.students WHERE school_id='${schoolA}' AND first_name='Bulk' AND last_name='Import';`);
  assert.equal(importCount.split("\n").at(-1),"1","A repeated import must never create a second student");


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
