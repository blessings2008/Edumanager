import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const dates = await readFile(new URL("../src/attendance-date.ts", import.meta.url), "utf8");
const attendance = await readFile(new URL("../src/Attendance.tsx", import.meta.url), "utf8");

test("attendance date defaults are calculated in Africa/Blantyre", () => {
  assert.ok(dates.includes('const MALAWI_TIME_ZONE = "Africa/Blantyre"'));
  assert.match(dates, /timeZone: MALAWI_TIME_ZONE/);
  assert.match(dates, /export function localDate\(now = new Date\(\)\)/);
  assert.match(dates, /export function monthStart\(now = new Date\(\)\)/);
  assert.match(dates, /localDate\(now\)\.slice\(0, 7\)/);
});

test("attendance register uses the shared Malawi date helpers", () => {
  assert.match(attendance, /import \{ localDate, monthStart, displayDate \} from "\.\/attendance-date"/);
  assert.match(attendance, /useState\(localDate\)/);
  assert.match(attendance, /useState\(monthStart\)/);
  assert.match(attendance, /displayDate\(/);
  assert.doesNotMatch(attendance, /now\.getFullYear\(\)|now\.getMonth\(\)|now\.getDate\(\)/);
});

test("attendance date labels are formatted in Malawi timezone", () => {
  assert.match(dates, /new Intl\.DateTimeFormat\("en-MW", \{[\s\S]*?timeZone: MALAWI_TIME_ZONE/);
  assert.match(dates, /Date\.UTC\(Number\(year\), Number\(month\) - 1, Number\(day\), 12\)/);
});
