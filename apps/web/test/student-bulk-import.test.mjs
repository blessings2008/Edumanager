import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const importer = await readFile(new URL("../src/StudentBulkImport.tsx", import.meta.url), "utf8");
const workspace = await readFile(new URL("../src/SchoolWorkspace.tsx", import.meta.url), "utf8");
const styles = await readFile(new URL("../src/workspace.css", import.meta.url), "utf8");
const importMigration = await readFile(new URL("../../../supabase/migrations/20261231055202_student_import_idempotency.sql", import.meta.url), "utf8");
const postgresHarness = await readFile(new URL("../../api/test/school-records-migration-postgres.integration.test.ts", import.meta.url), "utf8");

test("bulk student import is permission-gated and uses the idempotent registration RPC", () => {
  assert.match(workspace, /canRegisterStudents = canWriteStudents && canReadAcademics/);
  assert.match(workspace, /selectedSchool\?\.role === "school_owner" \|\| selectedSchool\?\.role === "school_admin"/);
  assert.match(workspace, /canRegisterStudents && <StudentBulkImport/);
  assert.match(importer, /supabase\.rpc\("register_student_import_row"/);
  assert.match(importer, /p_school_id: schoolId/);
  assert.match(importer, /guardian_1_name:/);
  assert.match(importer, /guardian_2_name:/);
});

test("bulk student import previews and validates before creating records", () => {
  assert.match(importer, /No records are created until you select Import/);
  assert.match(importer, /parsed\.length < 2/);
  assert.match(importer, /This import contains more than 500 students/);
  assert.match(importer, /Duplicate student row in this file/);
  assert.match(importer, /Possible duplicate of an existing student/);
  assert.match(importer, /Add class_stream to identify the correct class stream/);
  assert.match(importer, /isCalendarDate\(values\.admission_date\)/);
  assert.match(importer, /values\.date_of_birth > values\.admission_date/);
});

test("bulk import UI has responsive preview styling", () => {
  assert.match(styles, /\.workspace-bulk-import/);
  assert.match(styles, /@media\(max-width:560px\)\{\.workspace-bulk-import/);
});


test("only essential columns are mandatory and optional profile fields default to blank", () => {
  assert.match(importer, /const REQUIRED_HEADERS = \["first_name", "last_name", "admission_date", "class_name", "academic_year"\]/);
  assert.match(importer, /REQUIRED_HEADERS\.filter\(header => !headers\.includes\(header\)\)/);
  assert.match(importer, /Object\.fromEntries\(HEADERS\.map\(header => \[header, ""\]\)\)/);
  assert.match(importer, /duplicate column headings/);
});

test("valid rows can be imported while invalid rows are corrected, without duplicate submission", () => {
  assert.match(importer, /rows\.filter\(row => !row\.errors\.length && !row\.imported\)/);
  assert.match(importer, /const pending = rows\.filter\(row => !row\.errors\.length && !row\.imported\)/);
  assert.match(importer, /registrationError = rpcError\.message/);
  assert.match(importer, /registrationError: row\.registrationError/);
  assert.match(importer, /imported: !rpcError/);
  assert.match(importer, /skipped: invalidCount/);
  assert.match(importer, /You can import ready rows while correcting the others/);
});


test("student import accepts native XLSX and CSV workbooks", () => {
  assert.match(importer, /readSheet\(file, \{ worker: false \}\)/);
  assert.match(importer, /readSpreadsheet\(file\)/);
  assert.ok(importer.includes('endsWith(".xlsx")'));
  assert.match(importer, /accept="\.csv,\.xlsx/);
  assert.match(importer, /cell\.getUTCFullYear\(\)/);
});

test("valid rows remain importable while invalid rows are corrected", () => {
  assert.match(importer, /const invalidCount = rows\.filter\(row => row\.errors\.length > 0\)\.length/);
  assert.match(importer, /if \(!supabase \|\| busy \|\| !rows\.length \|\| !validCount\) return/);
  assert.match(importer, /const pending = rows\.filter\(row => !row\.errors\.length && !row\.imported\)/);
  assert.match(importer, /skipped: invalidCount/);
});

test("bulk import validates and normalizes sex values accepted by student registration", () => {
  assert.match(importer, /const sexValues = \["Female", "Male", "Prefer not to say"\]/);
  assert.match(importer, /normalizedSex = sexValues\.find\(option => option\.toLowerCase\(\) === values\.sex\.toLowerCase\(\)\)/);
  assert.match(importer, /Sex must be Female, Male, or Prefer not to say/);
});

test("bulk import retries are idempotent after a committed request times out", () => {
  assert.match(importer, /register_student_import_row/);
  assert.match(importer, /already_registered/);
  assert.match(importer, /Recovered safely from an earlier attempt/);
  assert.match(importer, /normalizedPhone/);
  assert.match(importer, /normalizedEmail/);
  assert.match(importMigration, /create table public\.student_import_row_receipts/);
  assert.match(importMigration, /pg_advisory_xact_lock/);
  assert.match(importMigration, /md5\(p_student::text\)/);
  assert.match(importMigration, /public\.register_student\(/);
  assert.match(postgresHarness, /Retrying a committed row should return its existing student/);
  assert.match(postgresHarness, /A repeated import must never create a second student/);
});
