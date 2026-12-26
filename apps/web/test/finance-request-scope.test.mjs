import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const finance = await readFile(new URL("../src/Finance.tsx", import.meta.url), "utf8");

test("finance data is cleared immediately when school, account or permissions change", () => {
  assert.match(finance, /setInvoices\(\[\]\); setPayments\(\[\]\); setAdjustments\(\[\]\); setCategories\(\[\]\); setStructures\(\[\]\);/);
  assert.match(finance, /\}, \[schoolId, accessToken, canRead\]\)/);
  assert.match(finance, /activeFinanceScope\.current = \{ schoolId, accessToken, canRead, studentScopeId \}/);
});

test("finance loaders ignore responses and errors belonging to a previous scope", () => {
  assert.equal((finance.match(/activeFinanceScope\.current\.canRead === requestCanRead/g) ?? []).length, 13);
  assert.match(finance, /if \(!\(activeFinanceScope\.current\.schoolId === requestSchoolId/);
  assert.match(finance, /finally \{ if \(activeFinanceScope\.current\.schoolId === requestSchoolId/);
});

test("finance loading indicators are released when read permission is absent", () => {
  assert.match(finance, /if \(!canRead\) \{ setPayments\(\[\]\); setPaymentsLoading\(false\); return; \}/);
  assert.match(finance, /if \(manualOnly \|\| !canRead\) \{ setAdjustments\(\[\]\); setAdjustmentsLoading\(false\); return; \}/);
  assert.match(finance, /if \(!canRead\) \{ setCategories\(\[\]\); setStructures\(\[\]\); setCatalogLoading\(false\); return; \}/);
});
