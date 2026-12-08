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
CREATE SCHEMA public AUTHORIZATION CURRENT_USER;
GRANT ALL ON SCHEMA public TO PUBLIC;
CREATE SCHEMA auth;
CREATE SCHEMA private;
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
INSERT INTO public.guardians (id, school_id, full_name) VALUES
  ('${guardianA}', '${schoolA}', 'Guardian A');
`);

  const draftInvoiceId = runPsql(
    "BEGIN;
SET LOCAL ROLE authenticated;
"
    + "SELECT set_config('request.jwt.claim.sub', '" + authA + "', true);
"
    + "SELECT public.create_fee_invoice_draft('" + schoolA + "', '" + studentA + "', '" + yearA + "', '2026-12-31', 'Draft invoice test', "
    + "'[{\"description\":\"Tuition fees\",\"quantity\":1,\"unitAmount\":125000}]'::jsonb)->>'invoice_id';
COMMIT;"
  ).split("
").at(-1);
  assert.ok(draftInvoiceId, "Draft invoice RPC should return an invoice identifier");
  assert.match(draftInvoiceId, /^[0-9a-f-]{36}$/i, "Draft invoice RPC should return a valid invoice identifier");

  const draftInvoiceState = runPsql(
    "BEGIN;
SET LOCAL ROLE authenticated;
"
    + "SELECT set_config('request.jwt.claim.sub', '" + authA + "', true);
"
    + "SELECT i.status || ':' || count(l.id)::text || ':' || sum(l.line_total)::text "
    + "FROM public.student_invoices i JOIN public.student_invoice_lines l "
    + "ON l.school_id=i.school_id AND l.invoice_id=i.id "
    + "WHERE i.id='" + draftInvoiceId + "' AND i.school_id='" + schoolA + "' GROUP BY i.status;
COMMIT;"
  );
  assert.equal(draftInvoiceState.split("
").at(-1), "draft:1:125000.00",
    "Draft invoice and all line items must be created atomically in the requested school");

  runPsql(
    "BEGIN;
SET LOCAL ROLE authenticated;
"
    + "SELECT set_config('request.jwt.claim.sub', '" + authA + "', true);
"
    + "SELECT public.create_fee_invoice_draft('" + schoolA + "', '" + studentB + "', '" + yearA + "', null, '', "
    + "'[{\"description\":\"Cross-school attempt\",\"quantity\":1,\"unitAmount\":100}]'::jsonb);
COMMIT;"
  , true);

  const createdCategoryId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT public.create_fee_category('${schoolA}', 'labs', 'Laboratory fees', 'Science practical materials')->>'category_id';
COMMIT;
`).split("
").at(-1);
  assert.ok(createdCategoryId, "The category RPC should return a category identifier");
  assert.match(createdCategoryId, /^[0-9a-f-]{36}$/i);

  const createdStructureId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT public.create_fee_structure(
  '${schoolA}', '${yearA}', '${classA}', '${createdCategoryId}',
  'Standard 1 laboratory fee', 10000, '2026-12-31', true
)->>'structure_id';
COMMIT;
`).split("
").at(-1);
  assert.ok(createdStructureId, "The fee structure RPC should return a structure identifier");
  assert.match(createdStructureId, /^[0-9a-f-]{36}$/i);

  const createdFeeSetup = runPsql(`
SELECT c.code || ':' || c.created_by::text || ':' || fs.currency_code || ':' || fs.amount::text
FROM public.fee_categories c
JOIN public.fee_structures fs ON fs.school_id=c.school_id AND fs.category_id=c.id
WHERE c.id='${createdCategoryId}' AND fs.id='${createdStructureId}';
`);
  assert.equal(createdFeeSetup.split("\n").at(-1), "LABS:" + userA + ":MWK:10000.00",
    "Fee setup RPCs must normalize category codes, derive the creator and use the school's currency");

  runPsql(`
INSERT INTO public.class_enrolments(school_id,student_id,class_id,academic_year_id)
VALUES ('${schoolA}','${studentA}','${classA}','${yearA}');
`);

  const structureBackedInvoiceId = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT public.create_fee_invoice_draft(
  '${schoolA}', '${studentA}', '${yearA}', null, 'Fee structure-backed invoice',
  '[{"description":"Standard 1 laboratory fee","quantity":1,"unitAmount":10000,"categoryId":"${createdCategoryId}","feeStructureId":"${createdStructureId}"}]'::jsonb
)->>'invoice_id';
COMMIT;
`).split("\n").at(-1);
  assert.ok(structureBackedInvoiceId, "A valid enrolled student should be invoiced from an active fee structure");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authTeacher}', true);
SELECT public.create_fee_category('${schoolA}', 'DENIED', 'Teacher category', '');
COMMIT;
`, true);

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authA}', true);
SELECT public.create_fee_structure(
  '${schoolA}', '${yearA}', '${classA}', '${createdCategoryId}',
  'Invalid amount', -100, null, true
);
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
  assert.equal(visibleToA.split("
").at(-1), "A-001", "School A must not see School B's student");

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
  assert.equal(inserted.split("
").at(-1), "2", "A member can insert a student in their own school");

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
  assert.equal(changedRows.split("
").at(-1), "0", "School A must not update School B's student");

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
  assert.equal(adminVisible.split("
").at(-1), "A-001,A-002", "School admin must see only their school's students");

  const otherSchoolVisible = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authB}', true);
SELECT string_agg(admission_number, ',' ORDER BY admission_number) FROM public.students;
COMMIT;
`);
  assert.equal(otherSchoolVisible.split("
").at(-1), "B-001", "School B admin must not see School A students");

  const teacherVisible = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authTeacher}', true);
SELECT count(*) FROM public.students;
COMMIT;
`);
  assert.equal(teacherVisible.split("
").at(-1), "0", "Teachers must not receive broad student-record access");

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
  assert.equal(financeWriteGrants.split("
").at(-1), "false:false:false:false:false",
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
  assert.equal(partialBalance.split("
").at(-1), "45000.00:20000.00:25000.00",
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
  assert.equal(settledBalance.split("
").at(-1), "45000.00:45000.00:0.00",
    "The balance must reach zero after the remaining instalment is recorded");

  const parentFeeSnapshot = runPsql(`
SELECT
  (private.parent_finance_snapshot('${schoolA}','${studentA}')->>'outstanding')
  || ':' || (private.parent_finance_snapshot('${schoolA}','${studentA}')->>'totalPaid')
  || ':' || jsonb_array_length(private.parent_finance_snapshot('${schoolA}','${studentA}')->'payments')::text;
`);
  assert.equal(parentFeeSnapshot.split("
").at(-1), "0.00:45000.00:2",
    "The parent read model must expose only issued fee balances and confirmed receipt allocations");
  const helperExposure = runPsql(`
SELECT has_function_privilege('authenticated', 'private.parent_finance_snapshot(uuid,uuid)', 'EXECUTE');
`);
  assert.equal(helperExposure.split("
").at(-1), "f",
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
  assert.equal(schoolBInvoices.split("
").at(-1), "0",
    "School B must not see School A invoices");

  const teacherInvoices = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authTeacher}', true);
SELECT count(*) FROM public.student_invoices;
COMMIT;
`);
  assert.equal(teacherInvoices.split("
").at(-1), "0",
    "Teachers without finance permission must not see invoices");

  const financeReaderInvoices = runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authFinanceReader}', true);
SELECT count(*) FROM public.student_invoices;
COMMIT;
`);
  assert.equal(financeReaderInvoices.split("\n").at(-1), "3",
    "Finance-read staff can view issued invoices and drafts in their school");

  runPsql(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${authFinanceReader}', true);
INSERT INTO public.fee_categories (school_id, code, name, created_by)
VALUES ('${schoolA}', 'DENIED', 'Denied category', '${financeReaderUser}');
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
  assert.equal(inactiveMembershipVisible.split("
").at(-1), "0", "Suspended membership must lose tenant visibility");

  runPsql(`DROP OWNED BY ${role}; DROP ROLE ${role};`);
});
