import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const source = await readFile(new URL("../src/billingDates.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const dir = await mkdtemp(join(tmpdir(), "billing-dates-"));
const file = join(dir, "billingDates.mjs");
await writeFile(file, outputText);
const dates = await import(pathToFileURL(file).href);

test("Malawi day boundaries are stable regardless of browser timezone", () => {
  const start = dates.malawiDayBoundary("2026-12-19", false);
  const end = dates.malawiDayBoundary("2026-12-19", true);
  assert.equal(start.toISOString(), "2026-12-18T22:00:00.000Z");
  assert.equal(end.toISOString(), "2026-12-19T21:59:59.000Z");
  for (const zone of ["UTC", "America/New_York", "Asia/Tokyo"]) {
    process.env.TZ = zone;
    assert.equal(dates.malawiDayBoundary("2026-12-19", false).toISOString(), "2026-12-18T22:00:00.000Z");
    assert.equal(dates.malawiDayBoundary("2026-12-19", true).toISOString(), "2026-12-19T21:59:59.000Z");
  }
});

test("Malawi datetime-local values become the correct absolute instant", () => {
  assert.equal(dates.malawiDateTime("2026-12-19T09:30").toISOString(), "2026-12-19T07:30:00.000Z");
  process.env.TZ = "UTC";
  assert.equal(dates.malawiDateTime("2026-12-19T09:30").toISOString(), "2026-12-19T07:30:00.000Z");
  process.env.TZ = "America/Los_Angeles";
  assert.equal(dates.malawiDateTime("2026-12-19T09:30").toISOString(), "2026-12-19T07:30:00.000Z");
});

test("invalid dates and times are rejected", () => {
  assert.ok(Number.isNaN(dates.malawiDayBoundary("2026-02-30", false).getTime()));
  assert.ok(Number.isNaN(dates.malawiDateTime("2026-12-19T25:90").getTime()));
});

test("catalogue setup treats its date-only effective-from input as a Malawi calendar date", async () => {
  const billingUi = await readFile(new URL("../src/PlatformBilling.tsx", import.meta.url), "utf8");
  assert.match(billingUi, /const effective = malawiDayBoundary\\(effectiveFrom, false\\)/);
  assert.doesNotMatch(billingUi, /const effective = malawiDateTime\\(effectiveFrom\\)/);
});
