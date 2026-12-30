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
          { accountId: debitAccountId, costCentreId: periodId, debit: 1000, credit: 0, description: "Cash received" },
          { accountId: creditAccountId, debit: 0, credit: 1000, description: "Opening funds" },
        ],
      },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(calls.length, 1);
    const call = calls[0] as { schoolId: string; periodId: string; idempotencyKey: string; lines: { debit: number; credit: number; costCentreId?: string }[] };
    assert.equal(call.schoolId, schoolId);
    assert.equal(call.periodId, periodId);
    assert.equal(call.idempotencyKey, "test-opening-entry-001");
    assert.equal(call.lines[0].costCentreId, periodId);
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

test("financial period close readiness requires finance:write and is scoped to the active school", async () => {
  const calls: unknown[] = [];
  const readiness = {
    periodId, periodStatus: "open", openReconciliations: 0, pendingExpenses: 0,
    unpostedExpenses: 0, unpostedFeeReceipts: 0, unpostedIncome: 0, ready: true,
  };
  const app = buildApp(config, false, dependencies(["finance:write"], {
    readFinancePeriodCloseReadiness: async input => { calls.push(input); return readiness; },
  }));
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${schoolId}/finance/accounting/periods/${periodId}/close-readiness`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().data, readiness);
    assert.deepEqual(calls, [{ schoolId, periodId, accessToken: "valid.finance.accounting.access.token" }]);
  } finally { await app.close(); }
});

test("financial period close readiness denies users without finance:write", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:read"], {
    readFinancePeriodCloseReadiness: async () => { called = true; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${schoolId}/finance/accounting/periods/${periodId}/close-readiness`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
    });
    assert.equal(response.statusCode, 403);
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
      payload: { reportsReviewed: true, exceptionsReviewed: true },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().data, { periodId, status: "closed" });
    assert.deepEqual(calls, [{ schoolId, periodId, reportsReviewed: true, exceptionsReviewed: true, accessToken: "valid.finance.accounting.access.token" }]);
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


test("expense workspace is school scoped and requires finance:read", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:read"], {
    readFinanceExpenseWorkspace: async input => {
      calls.push(input);
      return { suppliers: [], expenses: [], expenseAccounts: [], paymentAccounts: [], costCentres: [] };
    },
  }));
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${schoolId}/finance/expenses`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(calls, [{ schoolId, accessToken: "valid.finance.accounting.access.token" }]);
  } finally { await app.close(); }
});

test("supplier creation validates and uses the authenticated school", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:write"], {
    createFinanceSupplier: async input => { calls.push(input); return { id: periodId, supplierName: input.supplierName, status: "active" }; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/suppliers`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { supplierName: "Ntcheu Stationery", phone: "+265 999 000 000" },
    });
    assert.equal(response.statusCode, 201);
    assert.deepEqual(calls, [{
      schoolId, supplierName: "Ntcheu Stationery", contactName: "", email: "", phone: "+265 999 000 000",
      taxReference: "", notes: "", accessToken: "valid.finance.accounting.access.token",
    }]);
  } finally { await app.close(); }
});

test("expense creation validates amounts and passes school scoped account data", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:write"], {
    createFinanceExpense: async input => { calls.push(input); return { id: periodId, expenseNumber: "EXP-20261226-ABCD1234", status: "pending_approval" }; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/expenses`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: {
        supplierId: null, description: "December electricity bill", expenseDate: "2026-12-26",
        dueDate: "2026-12-31", amount: 12500.5, currencyCode: "MWK",
        expenseAccountId: debitAccountId, costCentreId: creditAccountId, reference: "ESCOM-001", notes: "School premises",
      },
    });
    assert.equal(response.statusCode, 201);
    assert.deepEqual(calls, [{
      schoolId, supplierId: null, description: "December electricity bill", expenseDate: "2026-12-26",
      dueDate: "2026-12-31", amount: 12500.5, currencyCode: "MWK",
      expenseAccountId: debitAccountId, costCentreId: creditAccountId, reference: "ESCOM-001", notes: "School premises",
      accessToken: "valid.finance.accounting.access.token",
    }]);
  } finally { await app.close(); }
});

test("expense creation rejects invalid currency or amount before persistence", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:write"], {
    createFinanceExpense: async () => { called = true; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/expenses`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { description: "Fuel", expenseDate: "2026-12-26", amount: 10.001, currencyCode: "MWK", expenseAccountId: debitAccountId },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(called, false);
  } finally { await app.close(); }
});

test("expense review and payment routes enforce school scoped approval and payment actions", async () => {
  const reviewCalls: unknown[] = [];
  const payCalls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:write"], {
    reviewFinanceExpense: async input => { reviewCalls.push(input); return { id: periodId, status: "approved" }; },
    payFinanceExpense: async input => { payCalls.push(input); return { id: periodId, status: "paid" }; },
  }));
  try {
    const review = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/expenses/${periodId}/review`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" }, payload: { decision: "approve" },
    });
    assert.equal(review.statusCode, 200);
    assert.deepEqual(reviewCalls, [{
      schoolId, expenseId: periodId, decision: "approve", reason: "", accessToken: "valid.finance.accounting.access.token",
    }]);
    const pay = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/expenses/${periodId}/pay`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { paymentAccountId: debitAccountId, paymentMethod: "bank_transfer", paidAt: "2026-12-26", paymentReference: "BANK-002" },
    });
    assert.equal(pay.statusCode, 200);
    assert.deepEqual(payCalls, [{
      schoolId, expenseId: periodId, paymentAccountId: debitAccountId, paymentMethod: "bank_transfer",
      paidAt: "2026-12-26", paymentReference: "BANK-002", accessToken: "valid.finance.accounting.access.token",
    }]);
  } finally { await app.close(); }
});

test("expense mutation endpoints deny finance readers without finance:write", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:read"], {
    createFinanceSupplier: async () => { called = true; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/suppliers`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { supplierName: "Stationery supplier" },
    });
    assert.equal(response.statusCode, 403);
    assert.equal(called, false);
  } finally { await app.close(); }
});


test("income workspace is school scoped and requires finance:read", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:read"], {
    readFinanceIncomeWorkspace: async input => { calls.push(input); return { incomeRecords: [], incomeAccounts: [], depositAccounts: [] }; },
  }));
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${schoolId}/finance/income`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(calls, [{ schoolId, accessToken: "valid.finance.accounting.access.token" }]);
  } finally { await app.close(); }
});

test("income recording validates and passes school scoped ledger accounts", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:write"], {
    recordFinanceIncome: async input => { calls.push(input); return { id: periodId, incomeNumber: "INC-20261226-ABCD1234", status: "posted" }; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/income`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: {
        incomeSource: "donation", description: "Community library donation", incomeDate: "2026-12-26",
        amount: 50000, currencyCode: "MWK", incomeAccountId: debitAccountId,
        depositAccountId: creditAccountId, paymentMethod: "bank_transfer", reference: "DON-001", notes: "Library project",
      },
    });
    assert.equal(response.statusCode, 201);
    assert.deepEqual(calls, [{
      schoolId, incomeSource: "donation", description: "Community library donation", incomeDate: "2026-12-26",
      amount: 50000, currencyCode: "MWK", incomeAccountId: debitAccountId,
      depositAccountId: creditAccountId, paymentMethod: "bank_transfer", reference: "DON-001",
      notes: "Library project", accessToken: "valid.finance.accounting.access.token",
    }]);
  } finally { await app.close(); }
});

test("income recording rejects invalid source and amount before persistence", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:write"], {
    recordFinanceIncome: async () => { called = true; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/income`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { incomeSource: "salary", description: "Donation", incomeDate: "2026-12-26",
        amount: 100.001, currencyCode: "MWK", incomeAccountId: debitAccountId,
        depositAccountId: creditAccountId, paymentMethod: "cash" },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(called, false);
  } finally { await app.close(); }
});



test("income reversal requires finance:write and posts a reasoned school-scoped reversal", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:write"], {
    reverseFinanceIncome: async input => { calls.push(input); return { id: periodId, status: "reversed", reversalJournalEntryId: debitAccountId }; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/income/${periodId}/reverse`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { reversalDate: "2026-12-26", reason: "Duplicate income receipt", confirmCashEffect: true },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(calls, [{
      schoolId, incomeId: periodId, reversalDate: "2026-12-26",
      reason: "Duplicate income receipt", confirmCashEffect: true, accessToken: "valid.finance.accounting.access.token",
    }]);
  } finally { await app.close(); }
});

test("income reversal rejects invalid reason before persistence", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:write"], {
    reverseFinanceIncome: async () => { called = true; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/income/${periodId}/reverse`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { reversalDate: "2026-12-26", reason: "x" },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(called, false);
  } finally { await app.close(); }
});


test("financial statements require finance:read and use the authenticated school and selected period", async () => {
  const calls: unknown[] = [];
  const statement = {
    period: { id: periodId, name: "2027 Financial Year", start: "2027-01-01", end: "2027-12-31" },
    incomeStatement: { income: [], expenses: [], totalIncome: 0, totalExpenses: 0, netResult: 0 },
    balanceSheet: { accounts: [], assets: 0, liabilities: 0, equity: 0, retainedEarnings: 0, totalEquityIncludingResults: 0, balanced: true },
    cashFlowStatement: {
      method: "indirect_ledger_movement",
      operating: { accounts: [], inflows: 0, outflows: 0, net: 0 },
      investing: { accounts: [], inflows: 0, outflows: 0, net: 0 },
      financing: { accounts: [], inflows: 0, outflows: 0, net: 0 },
      openingCash: 0, closingCash: 0, netChange: 0, classifiedNetChange: 0, reconciles: true,
    },
  };
  const app = buildApp(config, false, dependencies(["finance:read"], {
    readFinanceStatements: async input => { calls.push(input); return statement; },
  }));
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${schoolId}/finance/accounting/statements/${periodId}`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().data, statement);
    assert.deepEqual(calls, [{ schoolId, periodId, accessToken: "valid.finance.accounting.access.token" }]);
  } finally { await app.close(); }
});

test("financial statements reject invalid period identifiers before persistence", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:read"], {
    readFinanceStatements: async () => { called = true; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${schoolId}/finance/accounting/statements/not-a-uuid`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(called, false);
  } finally { await app.close(); }
});


test("budget workspace is school scoped and requires finance:read", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:read"], {
    readFinanceBudgetWorkspace: async input => { calls.push(input); return { budgets: [] }; },
  }));
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${schoolId}/finance/accounting/budgets`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().data, { budgets: [] });
    assert.deepEqual(calls, [{ schoolId, accessToken: "valid.finance.accounting.access.token" }]);
  } finally { await app.close(); }
});

test("budget creation validates allocations and passes tenant-scoped data", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:write"], {
    createFinanceBudget: async input => { calls.push(input); return { budgetId: periodId, lineCount: 1, totalBudget: 120000, status: "draft" }; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/accounting/budgets`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { budgetName: "2027 Operations", periodId, lines: [
        { accountId: debitAccountId, costCentreId: creditAccountId, department: "Administration", amount: 120000, notes: "Stationery and utilities" },
      ] },
    });
    assert.equal(response.statusCode, 201);
    assert.deepEqual(calls, [{
      schoolId, periodId, budgetName: "2027 Operations",
      lines: [{ accountId: debitAccountId, costCentreId: creditAccountId, department: "Administration", amount: 120000, notes: "Stationery and utilities" }],
      accessToken: "valid.finance.accounting.access.token",
    }]);
  } finally { await app.close(); }
});

test("budget creation rejects malformed allocation amounts before persistence", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:write"], {
    createFinanceBudget: async () => { called = true; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/accounting/budgets`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { budgetName: "2027 Operations", periodId, lines: [
        { accountId: debitAccountId, costCentreId: creditAccountId, department: "Administration", amount: 120000.001 },
      ] },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(called, false);
  } finally { await app.close(); }
});


test("cost-centre listing is scoped to the active school and finance readers", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:read"], {
    readFinanceCostCentres: async input => { calls.push(input); return [{ id: periodId, cost_centre_code: "ADMIN", cost_centre_name: "Administration", is_active: true }]; },
  }));
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${schoolId}/finance/cost-centres`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().data.costCentres[0].cost_centre_code, "ADMIN");
    assert.deepEqual(calls, [{ schoolId, accessToken: "valid.finance.accounting.access.token" }]);
  } finally { await app.close(); }
});

test("cost-centre creation requires finance write permission and validates code", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:write"], {
    createFinanceCostCentre: async input => { called = true; return { id: periodId, code: input.code, name: input.name }; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/cost-centres`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { code: "ADMIN", name: "Administration" },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().data.code, "ADMIN");
    const invalid = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/cost-centres`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { code: "bad code!", name: "Bad centre" },
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal(called, true);
  } finally { await app.close(); }
});

test("expense creation rejects a missing cost centre before persistence", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:write"], {
    createFinanceExpense: async () => { called = true; return { id: periodId }; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/expenses`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { description: "School electricity bill", expenseDate: "2026-12-26", amount: 5000,
        currencyCode: "MWK", expenseAccountId: debitAccountId },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(called, false);
  } finally { await app.close(); }
});


test("reconciliation workspace requires finance:read and passes only the active school scope", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:read"], {
    readFinanceReconciliationWorkspace: async input => {
      calls.push(input);
      return { accounts: [], periods: [], reconciliations: [], lines: [], ledgerEntries: [], ledgerLines: [], matchedLedgerLineIds: [], events: [] };
    },
  }));
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${schoolId}/finance/reconciliations`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().data.reconciliations, []);
    assert.deepEqual(calls, [{ schoolId, reconciliationId: undefined, accessToken: "valid.finance.accounting.access.token" }]);
  } finally { await app.close(); }
});

test("reconciliation creation validates balances and passes account, period and statement dates", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:write"], {
    financeReconciliationActions: {
      create: async input => { calls.push(input); return { id: periodId, status: "in_progress" }; },
      addLine: async () => null, importLines: async () => null, match: async () => null, unmatch: async () => null,
      ignore: async () => null, complete: async () => null,
    },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/reconciliations`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { accountId: debitAccountId, periodId, statementStart: "2026-12-01", statementEnd: "2026-12-26",
        openingBalance: 100000, closingBalance: 125000, currencyCode: "MWK", sourceType: "manual", sourceName: "Bank statement" },
    });
    assert.equal(response.statusCode, 201);
    assert.deepEqual(calls, [{
      schoolId, accountId: debitAccountId, periodId, statementStart: "2026-12-01", statementEnd: "2026-12-26",
      openingBalance: 100000, closingBalance: 125000, currencyCode: "MWK", sourceType: "manual",
      sourceName: "Bank statement", accessToken: "valid.finance.accounting.access.token",
    }]);
    const invalid = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/reconciliations`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { accountId: debitAccountId, periodId, statementStart: "2026-12-27", statementEnd: "2026-12-26",
        openingBalance: 100000, closingBalance: 125000, currencyCode: "MWK" },
    });
    assert.equal(invalid.statusCode, 400);
    const invalidPrecision = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/reconciliations`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { accountId: debitAccountId, periodId, statementStart: "2026-12-01", statementEnd: "2026-12-26",
        openingBalance: 100000.001, closingBalance: 125000, currencyCode: "MWK" },
    });
    assert.equal(invalidPrecision.statusCode, 400);
    assert.equal(calls.length, 1);
  } finally { await app.close(); }
});

test("reconciliation statement lines require a valid signed two-decimal amount", async () => {
  let called = 0;
  const app = buildApp(config, false, dependencies(["finance:write"], {
    financeReconciliationActions: {
      create: async () => null,
      addLine: async input => { called++; return { id: periodId, lineNumber: 1, amount: input.signedAmount }; },
      importLines: async () => null, match: async () => null, unmatch: async () => null, ignore: async () => null, complete: async () => null,
    },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/reconciliations/${periodId}/lines`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { transactionDate: "2026-12-20", description: "Airtel Money settlement", signedAmount: -1500, externalReference: "AM-001" },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().data.amount, -1500);
    const invalid = await app.inject({
      method: "POST", url: `/api/v1/schools/${schoolId}/finance/reconciliations/${periodId}/lines`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { transactionDate: "2026-12-20", description: "Bad amount", signedAmount: 1500.001 },
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal(called, 1);
  } finally { await app.close(); }
});

test("reconciliation matching requires a ledger line and ignore or unmatch requires an audit reason", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:write"], {
    financeReconciliationActions: {
      create: async () => null, addLine: async () => null,
      importLines: async () => null,
      match: async input => { calls.push({ action: "match", ...input }); return { matched: true }; },
      unmatch: async input => { calls.push({ action: "unmatch", ...input }); return true; },
      ignore: async input => { calls.push({ action: "ignore", ...input }); return true; },
      complete: async () => ({ status: "completed" }),
    },
  }));
  try {
    const base = `/api/v1/schools/${schoolId}/finance/reconciliations/${periodId}/lines/${debitAccountId}`;
    const matched = await app.inject({
      method: "POST", url: `${base}/match`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { journalLineId: creditAccountId },
    });
    assert.equal(matched.statusCode, 200);
    const invalid = await app.inject({
      method: "POST", url: `${base}/ignore`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { reason: "x" },
    });
    assert.equal(invalid.statusCode, 400);
    const ignored = await app.inject({
      method: "POST", url: `${base}/ignore`,
      headers: { authorization: "Bearer valid.finance.accounting.access.token" },
      payload: { reason: "Not a bank transaction" },
    });
    assert.equal(ignored.statusCode, 200);
    assert.deepEqual(calls.map(item => (item as { action: string }).action), ["match", "ignore"]);
  } finally { await app.close(); }
});


test("CSV reconciliation import validates batches, preserves idempotent retries and rejects duplicate references", async () => {
  const calls: unknown[] = [];
  let repeatImport = false;
  const app = buildApp(config, false, dependencies(["finance:write"], {
    financeReconciliationActions: {
      create: async () => null, addLine: async () => null,
      importLines: async input => { calls.push(input); return repeatImport ? { importedCount: 0, alreadyImported: true, lines: [] } : { importedCount: input.lines.length, alreadyImported: false, lines: [] }; },
      match: async () => null, unmatch: async () => null, ignore: async () => null, complete: async () => null,
    },
  }));
  try {
    const url = `/api/v1/schools/${schoolId}/finance/reconciliations/${periodId}/lines/import`;
    const headers = { authorization: "Bearer valid.finance.accounting.access.token" };
    const response = await app.inject({
      method: "POST", url, headers,
      payload: { fileName: "bank-december.csv", lines: [
        { transactionDate: "2026-12-10", description: "Cash deposit", signedAmount: 1000, externalReference: "BANK-1" },
        { transactionDate: "2026-12-11", description: "Mobile money settlement", signedAmount: -250, externalReference: "MM-2" },
        { transactionDate: "2026-12-12", description: "Small bank charge", signedAmount: -1.15, externalReference: "BANK-3" },
      ] },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().data.importedCount, 3);
    repeatImport = true;
    const repeated = await app.inject({
      method: "POST", url, headers,
      payload: { fileName: "bank-december.csv", lines: [
        { transactionDate: "2026-12-10", description: "Cash deposit", signedAmount: 1000, externalReference: "BANK-1" },
        { transactionDate: "2026-12-11", description: "Mobile money settlement", signedAmount: -250, externalReference: "MM-2" },
        { transactionDate: "2026-12-12", description: "Small bank charge", signedAmount: -1.15, externalReference: "BANK-3" },
      ] },
    });
    assert.equal(repeated.statusCode, 200);
    assert.equal(repeated.json().data.alreadyImported, true);
    const invalid = await app.inject({
      method: "POST", url, headers,
      payload: { lines: [
        { transactionDate: "2026-12-10", description: "Cash deposit", signedAmount: 1000, externalReference: "DUP-1" },
        { transactionDate: "2026-12-11", description: "Duplicate", signedAmount: 250, externalReference: "dup-1" },
      ] },
    });
    assert.equal(invalid.statusCode, 400);
    const invalidBatch = await app.inject({ method: "POST", url, headers, payload: { lines: Array.from({ length: 501 }, (_, i) => ({
      transactionDate: "2026-12-10", description: "Deposit " + i, signedAmount: 1, externalReference: "REF-" + i,
    })) } });
    assert.equal(invalidBatch.statusCode, 400);
    assert.equal(calls.length, 2);
    assert.equal((calls[0] as { sourceName: string }).sourceName, "bank-december.csv");
    assert.deepEqual((calls[0] as { lines: unknown[] }).lines, [
      { transactionDate: "2026-12-10", description: "Cash deposit", signedAmount: 1000, externalReference: "BANK-1" },
      { transactionDate: "2026-12-11", description: "Mobile money settlement", signedAmount: -250, externalReference: "MM-2" },
      { transactionDate: "2026-12-12", description: "Small bank charge", signedAmount: -1.15, externalReference: "BANK-3" },
    ]);
  } finally { await app.close(); }
});
