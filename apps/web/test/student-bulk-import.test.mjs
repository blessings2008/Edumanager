import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const importer = await readFile(new URL("../src/StudentBulkImport.tsx", import.meta.url), "utf8");
const workspace = await readFile(new URL("../src/SchoolWorkspace.tsx", import.meta.url), "utf8");
const styles = await readFile(new URL("../src/workspace.css", import.meta.url), "utf8");

test("bulk student import is permission-gated and uses the existing registration RPC", () => {
  assert.match(workspace, /canWriteStudents && canReadAcademics && <StudentBulkImport/);
  assert.match(importer, /supabase\.rpc\("register_student"/);
  assert.match(importer, /p_school_id: schoolId/);
  assert.match(importer, /p_guardian_1_name:/);
  assert.match(importer, /p_guardian_2_name:/);
});

test("bulk student import previews and validates before creating records", () => {
  assert.match(importer, /No records are created until you select Import/);
  assert.match(importer, /if \(rows\.length > 1/);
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
