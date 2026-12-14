import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const offline = await readFile(new URL("../src/attendance-offline.ts", import.meta.url), "utf8");
const attendance = await readFile(new URL("../src/Attendance.tsx", import.meta.url), "utf8");
const workspace = await readFile(new URL("../src/SchoolWorkspace.tsx", import.meta.url), "utf8");

test("offline register cache keys are isolated by authenticated user and school", () => {
  assert.match(offline, /function registerKey\(userId: string, schoolId: string, classId: string, date: string\)/);
  assert.match(offline, /\[userId, schoolId, classId, date\]\.join\(":"\)/);
});

test("pending attendance is stored and queried within the same user and school scope", () => {
  assert.match(offline, /export type PendingAttendanceSync = \{[\s\S]*?userId: string;[\s\S]*?schoolId: string;/);
  assert.match(offline, /getPendingAttendanceSyncs\(userId: string, schoolId: string\)/);
  assert.match(offline, /item\.userId === userId && item\.schoolId === schoolId/);
  assert.match(offline, /startsWith\(userId \+ ":" \+ schoolId \+ ":"\)/);
});

test("attendance workspace receives the verified Supabase user ID", () => {
  assert.match(workspace, /<Attendance userId=\{session\.user\.id\} schoolId=\{selectedSchoolId\}/);
  assert.match(attendance, /export default function Attendance\(\{ userId, schoolId,/);
});

test("attendance cache and queue operations always include the authenticated user scope", () => {
  assert.doesNotMatch(attendance, /readCachedAttendanceRegister\(schoolId,/);
  assert.doesNotMatch(attendance, /getPendingAttendanceSyncs\(schoolId\)/);
  assert.doesNotMatch(attendance, /cacheAttendanceRegister\(schoolId,/);
  assert.match(attendance, /queueAttendanceSync\(\{ userId, schoolId,/);
  assert.match(attendance, /\[userId, schoolId, canWrite\]/);
  assert.match(attendance, /activeScopeRef\.current\.userId !== item\.userId/);
  assert.match(attendance, /authData\.user\?\.id !== item\.userId/);
  assert.match(attendance, /activeScopeRef\.current\.userId !== userId/);
  assert.match(attendance, /activeScopeRef\.current\.schoolId !== schoolId/);
  assert.match(attendance, /if \(requestId !== requestSequence\.current \|\| activeScopeRef\.current\.userId !== userId \|\| activeScopeRef\.current\.schoolId !== schoolId\) return;/);
  assert.match(attendance, /if \(scopeChanged\) setSyncRetry/);
  assert.match(attendance, /\[syncPending, isOnline, syncRetry\]/);
  assert.match(attendance, /Never leave one account's cached register visible/);
});
