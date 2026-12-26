import assert from "node:assert/strict";
import test from "node:test";
import { buildApp, type ApiDependencies } from "../src/app.js";

const config = { port: 4000, host: "127.0.0.1", webOrigins: ["http://localhost:5173"], trustedProxies: [] };
const userId = "10000000-0000-4000-8000-000000000001";
const schoolId = "20000000-0000-4000-8000-000000000001";
const periodId = "30000000-0000-4000-8000-000000000001";
const debitAccountId = "40000000-0000-4000-8000-000000000001";
const creditAccountId = "50000000-0000-4000-8000-000000000001";

function dependencies(permissions: string[], overrides: Partial<ApiDependencies> = {}): ApiDependencies {
  return {
    authenticateRequest: async () => ({ userId, userStatus: "active", accessToken: "valid.finance.accounting.access.token" }),
    resolveTenantContext: async input => ({
      userId: input.authenticatedUserId, schoolId: input.requestedSchoolId,
      membershipId: "60000000-0000-4000-8000-000000000001", role: "school_admin", permissions,
    }),
    ...overrides,
  };
}

test("accounting workspace is available only to finance readers and is school scoped", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:read"], {
    readFinanceAccounting: async input => {
      calls.push(input);
      return { accounts: [], periods: [], journals: [], trialBalance: [] };
    },
  }));
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${schoolId}/finance/accounting`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(calls, [{ schoolId, accessToken: "valid.finance.accounting.access.token" }]);
  } finally { await app.close(); }
});

test("accounting workspace denies users without finance:read", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["students:read"], {
    readFinanceAccounting: async () => { called = true; return { accounts: [], periods: [], journals: [], trialBalance: [] }; },
  }));
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${schoolId}/finance/accounting`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
    });
    assert.equal(response.statusCode, 403);
    assert.equal(called, false);
  } finally { await app.close(); }
});

test("financial periods require finance:write and pass the selected school context", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:write"], {
    createFinancePeriod: async input => { calls.push(input); return { id: periodId, name: input.name, status: "open" }; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/accounting/periods`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { name: "2027 Financial Year", periodStart: "2027-01-01", periodEnd: "2027-12-31" },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().data.id, periodId);
    assert.deepEqual(calls, [{
      schoolId, name: "2027 Financial Year", periodStart: "2027-01-01", periodEnd: "2027-12-31",
      accessToken: "valid.finance.accounting.access.token",
    }]);
  } finally { await app.close(); }
});

test("financial period validation rejects invalid dates before persistence", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:write"], {
    createFinancePeriod: async () => { called = true; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/accounting/periods`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { name: "2027", periodStart: "2027-12-31", periodEnd: "2027-01-01" },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(called, false);
  } finally { await app.close(); }
});

test("journal posting accepts balanced lines and passes a stable idempotency key", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:write"], {
    postFinanceJournal: async input => { calls.push(input); return { id: periodId, entryNumber: "JRN-20270101-ABC12345", status: "posted" }; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/accounting/journals`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: {
        periodId, entryDate: "2027-01-01", description: "Opening cash entry", sourceType: "manual",
        idempotencyKey: "test-opening-entry-001",
        lines: [
          { accountId: debitAccountId, debit: 1000, credit: 0, description: "Cash received" },
          { accountId: creditAccountId, debit: 0, credit: 1000, description: "Opening funds" },
        ],
      },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(calls.length, 1);
    const call = calls[0] as { schoolId: string; periodId: string; idempotencyKey: string; lines: { debit: number; credit: number }[] };
    assert.equal(call.schoolId, schoolId);
    assert.equal(call.periodId, periodId);
    assert.equal(call.idempotencyKey, "test-opening-entry-001");
    assert.equal(call.lines.reduce((sum, line) => sum + line.debit, 0), call.lines.reduce((sum, line) => sum + line.credit, 0));
  } finally { await app.close(); }
});

test("unbalanced journal lines are rejected before the persistence layer", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:write"], {
    postFinanceJournal: async () => { called = true; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/accounting/journals`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: {
        periodId, entryDate: "2027-01-01", description: "Unbalanced journal", sourceType: "manual",
        idempotencyKey: "test-unbalanced-entry",
        lines: [
          { accountId: debitAccountId, debit: 1000, credit: 0 },
          { accountId: creditAccountId, debit: 0, credit: 900 },
        ],
      },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(called, false);
  } finally { await app.close(); }
});

test("closing a financial period requires finance:write and uses the active school", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:write"], {
    closeFinancePeriod: async input => { calls.push(input); return true; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/accounting/periods/${periodId}/close`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().data, { periodId, status: "closed" });
    assert.deepEqual(calls, [{ schoolId, periodId, accessToken: "valid.finance.accounting.access.token" }]);
  } finally { await app.close(); }
});

test("closing a period denies users without finance:write", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:read"], {
    closeFinancePeriod: async () => { called = true; return true; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/accounting/periods/${periodId}/close`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
    });
    assert.equal(response.statusCode, 403);
    assert.equal(called, false);
  } finally { await app.close(); }
});

test("legacy invoice creation is retired in favour of student account charges", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:write"], {
    createFinanceInvoiceDraft: async () => { called = true; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/invoices`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { studentId: debitAccountId, academicYearId: periodId, lines: [{ description: "Tuition", quantity: 1, unitAmount: 100 }] },
    });
    assert.equal(response.statusCode, 410);
    assert.match(response.json().message, /class fee structures and student account balances/i);
    assert.equal(called, false);
  } finally { await app.close(); }
});

test("legacy invoice issuing is retired without changing historical invoice records", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:write"], {
    issueFinanceInvoice: async () => { called = true; return true; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/invoices/${periodId}/issue`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
    });
    assert.equal(response.statusCode, 410);
    assert.match(response.json().message, /invoice issuing is retired/i);
    assert.equal(called, false);
  } finally { await app.close(); }
});
