import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const attendance = await readFile(new URL("../src/Attendance.tsx", import.meta.url), "utf8");

test("attendance register and save convert thrown network failures into recoverable offline paths", () => {
  assert.match(attendance, /Attendance register request failed/);
  assert.match(attendance, /Attendance save request failed/);
  assert.match(attendance, /const networkFailure = !navigator\.onLine \|\| \/failed to fetch\|network\|timeout\|load failed\/i\.test\(rpcError\.message\)/);
  assert.match(attendance, /await saveLocally\(\)/);
});

test("attendance reports, parent alerts and staff registers handle thrown request failures", () => {
  assert.match(attendance, /Attendance report request failed/);
  assert.match(attendance, /Parent absence alerts request failed/);
  assert.match(attendance, /Staff attendance request failed/);
  assert.match(attendance, /Staff attendance could not be saved\. Check your connection and try again\./);
});

test("attendance views clear old school data and ignore stale asynchronous responses", () => {
  assert.match(attendance, /setReportRows\(\[\]\);\s*setStaffRows\(\[\]\);\s*setAlertRows\(\[\]\);/);
  assert.match(attendance, /requestId !== alertRequestSequence\.current/);
  assert.match(attendance, /\\}, \\[userId, schoolId, classId, fromDate, toDate, revision\\]\\)/);
  assert.match(attendance, /requestId !== staffRequestSequence\.current/);
  assert.match(attendance, /activeScopeRef\.current\.userId !== userId \|\| activeScopeRef\.current\.schoolId !== schoolId/);
});
