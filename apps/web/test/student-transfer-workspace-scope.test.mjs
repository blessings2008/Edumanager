import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const transfers = await readFile(new URL("../src/StudentTransfers.tsx", import.meta.url), "utf8");

test("transfer workspace clears school-specific state when the active school changes", () => {
  assert.match(transfers, /const activeSchoolIdRef = useRef\(schoolId\)/);
  assert.match(transfers, /activeSchoolIdRef\.current = schoolId/);
  assert.match(transfers, /setSchoolNumber\(""\); setStudentId\(""\); setDestinationSchool\(""\);/);
  assert.match(transfers, /setSummary\(null\); setDestinationClasses\(\[\]\); setDestinationYears\(\[\]\);/);
  assert.match(transfers, /\}, \[schoolId\]\)/);
});

test("transfer actions do not apply stale results after a school switch", () => {
  assert.ok((transfers.match(/activeSchoolIdRef\.current !== requestSchoolId/g) ?? []).length >= 5);
  assert.match(transfers, /if \(activeSchoolIdRef\.current === requestSchoolId\) setBusy\(false\)/);
});

test("transfer RPC failures are presented to the user instead of leaving the form busy", () => {
  assert.match(transfers, /The transfer request could not be created\. Check your connection and try again\./);
  assert.match(transfers, /The transfer could not be verified\. Check your connection and try again\./);
  assert.match(transfers, /The records handover could not be completed/);
  assert.match(transfers, /handoverDetailsUnavailable/);
  assert.match(transfers, /Records handover completed\. The student has a new record and enrolment, but the academic history summary could not be loaded/);
  assert.match(transfers, /The transfer could not be declined/);
});
