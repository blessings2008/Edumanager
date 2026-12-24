import assert from "node:assert/strict";
import test from "node:test";
import { buildApp, type ApiDependencies } from "../src/app.js";

const config = {
  port: 4000,
  host: "127.0.0.1",
  webOrigins: ["http://localhost:5173"],
  trustedProxies: [],
};
const userId = "10000000-0000-4000-8000-000000000001";
const schoolId = "20000000-0000-4000-8000-000000000001";
const paymentId = "30000000-0000-4000-8000-000000000001";

function dependencies(permissions: string[], overrides: Partial<ApiDependencies> = {}): ApiDependencies {
  return {
    authenticateRequest: async () => ({
      userId, userStatus: "active", accessToken: "valid.finance.actions.access.token",
    }),
    resolveTenantContext: async (input) => ({
      userId: input.authenticatedUserId,
      schoolId: input.requestedSchoolId,
      membershipId: "40000000-0000-4000-8000-000000000001",
      role: "school_admin",
      permissions,
    }),
    ...overrides,
  };
}

test("receipt details are returned only through the authenticated finance-read tenant", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:read"], {
    readFinanceReceipt: async (input) => {
      calls.push(input);
      return { id: paymentId, receiptNumber: "EDU-2026-00000001", allocations: [] };
    },
  }));
  try {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/schools/${schoolId}/finance/payments/${paymentId}/receipt`,
      headers: { authorization: "Bearer valid.finance.actions.access.token" },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(response.json().data, {
      id: paymentId, receiptNumber: "EDU-2026-00000001", allocations: [],
    });
    assert.deepEqual(calls, [{
      schoolId, paymentId, accessToken: "valid.finance.actions.access.token",
    }]);
  } finally {
    await app.close();
  }
});

test("receipt details deny users without finance:read before calling persistence", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["students:read"], {
    readFinanceReceipt: async () => { called = true; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/schools/${schoolId}/finance/payments/${paymentId}/receipt`,
      headers: { authorization: "Bearer valid.finance.actions.access.token" },
    });
    assert.equal(response.statusCode, 403);
    assert.equal(called, false);
  } finally {
    await app.close();
  }
});

test("payment reversal requires finance:write and records the supplied reason", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies(["finance:write"], {
    reverseFinancePayment: async (input) => {
      calls.push(input);
      return { paymentId, status: "reversed", reversalReason: input.reason };
    },
  }));
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${schoolId}/finance/payments/${paymentId}/reverse`,
      headers: { authorization: "Bearer valid.finance.actions.access.token" },
      payload: { reason: "Duplicate payment entered in error" },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.json().data.status, "reversed");
    assert.deepEqual(calls, [{
      schoolId, paymentId, reason: "Duplicate payment entered in error",
      accessToken: "valid.finance.actions.access.token",
    }]);
  } finally {
    await app.close();
  }
});

test("payment reversal denies read-only finance users", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:read"], {
    reverseFinancePayment: async () => { called = true; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${schoolId}/finance/payments/${paymentId}/reverse`,
      headers: { authorization: "Bearer valid.finance.actions.access.token" },
      payload: { reason: "Duplicate entry" },
    });
    assert.equal(response.statusCode, 403);
    assert.equal(called, false);
  } finally {
    await app.close();
  }
});

test("payment reversal validates reason length before calling persistence", async () => {
  let called = false;
  const app = buildApp(config, false, dependencies(["finance:write"], {
    reverseFinancePayment: async () => { called = true; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${schoolId}/finance/payments/${paymentId}/reverse`,
      headers: { authorization: "Bearer valid.finance.actions.access.token" },
      payload: { reason: "no" },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(called, false);
  } finally {
    await app.close();
  }
});

for (const method of ["airtel_money", "mpamba"]) {
  test(`manual payment accepts ${method}`, async () => {
    const calls: unknown[] = [];
    const app = buildApp(config, false, dependencies(["finance:write"], {
      recordFinancePayment: async (input) => {
        calls.push(input);
        return { payment_id: paymentId, receipt_number: "EDU-2026-12345678" };
      },
    }));
    try {
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/schools/${schoolId}/finance/payments`,
        headers: { authorization: "Bearer valid.finance.actions.access.token" },
        payload: { invoiceId: paymentId, amount: 2500, paymentMethod: method, reference: "REF123", payerName: "Test payer", paidAt: "2026-12-24T10:00:00Z", notes: "" },
      });
      assert.equal(response.statusCode, 201);
      assert.equal(calls.length, 1);
      assert.equal((calls[0] as { paymentMethod: string }).paymentMethod, method);
    } finally {
      await app.close();
    }
  });
}
