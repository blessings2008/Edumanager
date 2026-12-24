import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const profile = await readFile(new URL("../src/StudentProfile.tsx", import.meta.url), "utf8");
const dates = await readFile(new URL("../src/attendance-date.ts", import.meta.url), "utf8");
const workspace = await readFile(new URL("../src/SchoolWorkspace.tsx", import.meta.url), "utf8");

test("student profile ignores stale responses after switching student or school", () => {
  assert.match(profile, /const loadSequence=useRef\(0\)/);
  assert.match(profile, /const requestId=\+\+loadSequence\.current/);
  assert.match(profile, /if\(requestId!==loadSequence\.current\)return;/);
  assert.match(profile, /return\(\)=>\{loadSequence\.current\+=1;\};/);
  assert.match(profile, /loadSequence\.current===requestId/);
});

test("student class placement defaults use the Africa\/Blantyre calendar date", () => {
  assert.match(profile, /import \{ localDate \} from "\.\/attendance-date"/);
  assert.match(profile, /useState\(localDate\(\)\)/);
  assert.match(profile, /const today=localDate\(\)/);
  assert.match(dates, /timeZone: MALAWI_TIME_ZONE/);
  assert.match(workspace, /import \{ localDate \} from "\.\/attendance-date"/);
  assert.match(workspace, /defaultValue=\{localDate\(\)\}/);
  assert.match(workspace, /edumanager-students-\$\{localDate\(\)\}\.csv/);
});
