import assert from "node:assert/strict";
import test from "node:test";
import { buildApp, type ApiDependencies } from "../src/app.js";

const config = {
  port: 4000,
  host: "127.0.0.1",
  webOrigins: ["http://localhost:5173"],
  trustedProxies: [],
  paychanguMode: "test" as const,
};
const userId = "10000000-0000-4000-8000-000000000001";
const authUserId = "20000000-0000-4000-8000-000000000001";
const schoolId = "30000000-0000-4000-8000-000000000001";
const membershipId = "40000000-0000-4000-8000-000000000001";

function tenantDependencies(role = "school_admin", overrides: Partial<ApiDependencies> = {}): ApiDependencies {
  return {
    authenticateRequest: async () => ({
      userId, authUserId, userStatus: "active", accessToken: "valid.subscription.access.token",
    }),
    resolveTenantContext: async (input) => ({
      userId: input.authenticatedUserId,
      schoolId: input.requestedSchoolId,
      membershipId,
      role,
    }),
    ...overrides,
  };
}

test("Founder can read current subscription billing durations", async () => {
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, authUserId, userStatus: "active" }),
    readPlatformSubscriptionBillingSettings: async (input) => {
      assert.equal(input.actorAuthUserId, authUserId);
      return { monthlyDurationMonths: 1, termlyDurationMonths: 4, annualDurationMonths: 12 };
    },
  });
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/platform/subscription-billing-settings" });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(response.json().data, { monthlyDurationMonths: 1, termlyDurationMonths: 4, annualDurationMonths: 12 });
  } finally { await app.close(); }
});

test("Founder can update billing durations with an audit reason", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, authUserId, userStatus: "active" }),
    updatePlatformSubscriptionBillingSettings: async (input) => {
      calls.push(input);
      return { monthlyDurationMonths: 1, termlyDurationMonths: 3, annualDurationMonths: 9 };
    },
  });
  try {
    const response = await app.inject({
      method: "PUT", url: "/api/v1/platform/subscription-billing-settings",
      payload: {
        requestId: "60000000-0000-4000-8000-000000000021",
        monthlyDurationMonths: 1, termlyDurationMonths: 3, annualDurationMonths: 9,
        reason: "Align termly subscription duration with approved policy",
      },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().data.termlyDurationMonths, 3);
    assert.deepEqual(calls[0], {
      actorAuthUserId: authUserId,
      requestId: "60000000-0000-4000-8000-000000000021",
      monthlyDurationMonths: 1, termlyDurationMonths: 3, annualDurationMonths: 9,
      reason: "Align termly subscription duration with approved policy",
    });
  } finally { await app.close(); }
});

test("billing duration updates reject invalid ranges before reaching the database", async () => {
  let calls = 0;
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, authUserId, userStatus: "active" }),
    updatePlatformSubscriptionBillingSettings: async () => { calls += 1; return {}; },
  });
  try {
    const response = await app.inject({
      method: "PUT", url: "/api/v1/platform/subscription-billing-settings",
      payload: {
        requestId: "60000000-0000-4000-8000-000000000022",
        monthlyDurationMonths: 1, termlyDurationMonths: 13, annualDurationMonths: 12,
        reason: "Invalid term duration",
      },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(calls, 0);
  } finally { await app.close(); }
});

test("school subscription endpoint returns only the authenticated tenant's admin-visible subscription", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, tenantDependencies("school_owner", {
    readSchoolPlatformSubscription: async (input) => {
      calls.push(input);
      return { subscription: { status: "active" }, invoices: [] };
    },
  }));
  try {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/schools/${schoolId}/subscription`,
      headers: { authorization: "Bearer valid.subscription.access.token" },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(response.json().data, { subscription: { status: "active" }, invoices: [] });
    assert.deepEqual(calls, [{
      schoolId,
      accessToken: "valid.subscription.access.token",
    }]);
  } finally {
    await app.close();
  }
});

test("school subscription endpoint denies non-administrator members before reading", async () => {
  let readerCalled = false;
  const app = buildApp(config, false, tenantDependencies("teacher", {
    readSchoolPlatformSubscription: async () => {
      readerCalled = true;
      return {};
    },
  }));
  try {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/schools/${schoolId}/subscription`,
      headers: { authorization: "Bearer valid.subscription.access.token" },
    });
    assert.equal(response.statusCode, 403);
    assert.equal(readerCalled, false);
  } finally {
    await app.close();
  }
});

test("platform subscription plan administration forwards verified Auth identity for database Founder verification", async () => {
  const calls: string[] = [];
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, authUserId, userStatus: "active" }),
    listPlatformSubscriptionPlans: async (input) => {
      calls.push(input.actorAuthUserId);
      return [{ code: "starter", status: "draft", versions: [] }];
    },
  });
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/platform/subscription-plans" });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(response.json().data, [{ code: "starter", status: "draft", versions: [] }]);
    assert.deepEqual(calls, [authUserId]);
  } finally {
    await app.close();
  }
});

test("platform subscription administration rejects users without a verified Auth subject", async () => {
  let readerCalled = false;
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, userStatus: "active" }),
    listPlatformSubscriptionPlans: async () => {
      readerCalled = true;
      return [];
    },
  });
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/platform/subscription-plans" });
    assert.equal(response.statusCode, 403);
    assert.equal(readerCalled, false);
  } finally {
    await app.close();
  }
});

test("platform subscription administration fails closed when its trusted adapter is unavailable", async () => {
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, authUserId, userStatus: "active" }),
  });
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/platform/subscriptions" });
    assert.equal(response.statusCode, 503);
    assert.equal(response.headers["cache-control"], "no-store");
  } finally {
    await app.close();
  }
});


test("Founder can create a draft plan with an idempotency request ID", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, authUserId, userStatus: "active" }),
    createPlatformSubscriptionPlan: async (input) => {
      calls.push(input);
      return { id: "50000000-0000-4000-8000-000000000001", code: "starter", status: "draft" };
    },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/platform/subscription-plans",
      payload: { requestId: "60000000-0000-4000-8000-000000000001", code: "starter", displayName: "Starter" },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().data.status, "draft");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      actorAuthUserId: authUserId,
      requestId: "60000000-0000-4000-8000-000000000001",
      code: "starter",
      displayName: "Starter",
    });
  } finally {
    await app.close();
  }
});

test("plan version endpoint accepts unpriced draft versions but never activates them", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, authUserId, userStatus: "active" }),
    createPlatformSubscriptionPlanVersion: async (input) => {
      calls.push(input);
      return { id: "70000000-0000-4000-8000-000000000001", status: "draft", amount: null };
    },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/platform/subscription-plans/50000000-0000-4000-8000-000000000001/versions",
      payload: {
        requestId: "60000000-0000-4000-8000-000000000002",
        currency: "MWK",
        amount: null,
        billingInterval: "monthly",
        entitlements: { attendance: true },
        limits: { students: 200 },
      },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().data.status, "draft");
    assert.equal(calls.length, 1);
    assert.equal((calls[0] as { amount: number | null }).amount, null);
  } finally {
    await app.close();
  }
});

test("plan version activation requires an explicit effective date", async () => {
  let calls = 0;
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, authUserId, userStatus: "active" }),
    activatePlatformSubscriptionPlanVersion: async () => {
      calls += 1;
      return { status: "active" };
    },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/platform/subscription-plan-versions/70000000-0000-4000-8000-000000000001/activate",
      payload: { requestId: "60000000-0000-4000-8000-000000000003" },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(calls, 0);
  } finally {
    await app.close();
  }
});


test("Founder can assign an active priced plan version with explicit billing dates and an audit reason", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, authUserId, userStatus: "active" }),
    assignPlatformSchoolSubscription: async (input) => {
      calls.push(input);
      return { subscriptionId: "80000000-0000-4000-8000-000000000001", status: "active" };
    },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/platform/subscriptions/assign",
      payload: {
        requestId: "60000000-0000-4000-8000-000000000004",
        schoolId: "30000000-0000-4000-8000-000000000001",
        planVersionId: "70000000-0000-4000-8000-000000000001",
        startsAt: "2026-12-17T08:00:00Z",
        periodStart: "2026-12-17T08:00:00Z",
        periodEnd: "2027-03-17T08:00:00Z",
        reason: "Approved school subscription",
      },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().data.status, "active");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      actorAuthUserId: authUserId,
      requestId: "60000000-0000-4000-8000-000000000004",
      schoolId: "30000000-0000-4000-8000-000000000001",
      planVersionId: "70000000-0000-4000-8000-000000000001",
      startsAt: "2026-12-17T08:00:00Z",
      periodStart: "2026-12-17T08:00:00Z",
      periodEnd: "2027-03-17T08:00:00Z",
      reason: "Approved school subscription",
    });
  } finally {
    await app.close();
  }
});

test("subscription assignment rejects missing billing dates and does not call the adapter", async () => {
  let calls = 0;
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, authUserId, userStatus: "active" }),
    assignPlatformSchoolSubscription: async () => { calls += 1; return {}; },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/platform/subscriptions/assign",
      payload: {
        requestId: "60000000-0000-4000-8000-000000000005",
        schoolId: "30000000-0000-4000-8000-000000000001",
        planVersionId: "70000000-0000-4000-8000-000000000001",
        startsAt: "2026-12-17T08:00:00Z",
        periodStart: "2026-12-17T08:00:00Z",
        periodEnd: "2026-12-17T08:00:00Z",
        reason: "Invalid period",
      },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(calls, 0);
  } finally {
    await app.close();
  }
});


test("Founder can issue a platform invoice with explicit due date, tax amount and reason", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, authUserId, userStatus: "active" }),
    issuePlatformSubscriptionInvoice: async (input) => {
      calls.push(input);
      return { invoiceId: "80000000-0000-4000-8000-000000000001", invoiceNumber: "EDU-2026-000001" };
    },
  });
  try {
    const response = await app.inject({
      method: "POST", url: "/api/v1/platform/subscription-invoices/issue",
      payload: {
        requestId: "60000000-0000-4000-8000-000000000006",
        subscriptionId: "70000000-0000-4000-8000-000000000001",
        dueAt: "2027-01-15T12:00:00Z", taxAmount: "0.00",
        reason: "Approved invoice tax treatment",
      },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().data.invoiceNumber, "EDU-2026-000001");
    assert.deepEqual(calls[0], {
      actorAuthUserId: authUserId,
      requestId: "60000000-0000-4000-8000-000000000006",
      subscriptionId: "70000000-0000-4000-8000-000000000001",
      dueAt: "2027-01-15T12:00:00Z",
      taxAmount: "0.00",
      reason: "Approved invoice tax treatment",
    });
  } finally { await app.close(); }
});

test("invoice issuance rejects omitted tax treatment and does not call the adapter", async () => {
  let calls = 0;
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, authUserId, userStatus: "active" }),
    issuePlatformSubscriptionInvoice: async () => { calls += 1; return {}; },
  });
  try {
    const response = await app.inject({
      method: "POST", url: "/api/v1/platform/subscription-invoices/issue",
      payload: {
        requestId: "60000000-0000-4000-8000-000000000007",
        subscriptionId: "70000000-0000-4000-8000-000000000001",
        dueAt: "2027-01-15T12:00:00Z", reason: "No tax decision",
      },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(calls, 0);
  } finally { await app.close(); }
});

test("Founder can confirm a manual platform subscription payment", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, authUserId, userStatus: "active" }),
    confirmPlatformSubscriptionPayment: async (input) => {
      calls.push(input);
      return { invoiceStatus: "partially_paid", outstanding: "50000.00" };
    },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/platform/subscription-invoices/80000000-0000-4000-8000-000000000001/payments/confirm",
      payload: {
        requestId: "60000000-0000-4000-8000-000000000008",
        amount: "75000.00", currency: "MWK", paymentReference: "BANK-REF-001",
        receivedAt: "2026-12-17T04:00:00Z", reason: "Bank statement reviewed",
      },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().data.invoiceStatus, "partially_paid");
    assert.deepEqual(calls[0], {
      actorAuthUserId: authUserId,
      requestId: "60000000-0000-4000-8000-000000000008",
      invoiceId: "80000000-0000-4000-8000-000000000001",
      amount: "75000.00", currency: "MWK", paymentReference: "BANK-REF-001",
      receivedAt: "2026-12-17T04:00:00Z", reason: "Bank statement reviewed",
    });
  } finally { await app.close(); }
});

test("manual payment route rejects a future received date", async () => {
  let calls = 0;
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, authUserId, userStatus: "active" }),
    confirmPlatformSubscriptionPayment: async () => { calls += 1; return {}; },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/platform/subscription-invoices/80000000-0000-4000-8000-000000000001/payments/confirm",
      payload: {
        requestId: "60000000-0000-4000-8000-000000000009",
        amount: "100.00", currency: "MWK", paymentReference: "FUTURE",
        receivedAt: "2099-12-17T04:00:00Z", reason: "Future date test",
      },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(calls, 0);
  } finally { await app.close(); }
});


test("school subscription plan options are available only to school owners and administrators", async () => {
  let calls = 0;
  const app = buildApp(config, false, tenantDependencies("school_owner", {
    readSchoolPayChanguCheckoutOptions: async () => {
      calls += 1;
      return [{ id: "70000000-0000-4000-8000-000000000001", planCode: "basic", amount: 150000 }];
    },
  }));
  try {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/schools/${schoolId}/subscription/paychangu/options`,
      headers: { authorization: "Bearer valid.subscription.access.token" },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.json().data[0].amount, 150000);
    assert.equal(calls, 1);
  } finally { await app.close(); }
});

test("school subscription plan options deny non-administrator members", async () => {
  let calls = 0;
  const app = buildApp(config, false, tenantDependencies("teacher", {
    readSchoolPayChanguCheckoutOptions: async () => { calls += 1; return []; },
  }));
  try {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/schools/${schoolId}/subscription/paychangu/options`,
      headers: { authorization: "Bearer valid.subscription.access.token" },
    });
    assert.equal(response.statusCode, 403);
    assert.equal(calls, 0);
  } finally { await app.close(); }
});

test("PayChangu checkout fails closed until real provider and database configuration is present", async () => {
  let calls = 0;
  const app = buildApp(config, false, tenantDependencies("school_admin", {
    createPayChanguCheckoutIntent: async () => { calls += 1; return {}; },
    attachPayChanguCheckout: async () => { calls += 1; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${schoolId}/subscription/paychangu/checkout`,
      headers: { authorization: "Bearer valid.subscription.access.token" },
      payload: {
        planVersionId: "70000000-0000-4000-8000-000000000001",
        requestId: "60000000-0000-4000-8000-000000000099",
      },
    });
    assert.equal(response.statusCode, 503);
    assert.equal(calls, 0);
  } finally { await app.close(); }
});

test("PayChangu status resolves and authorizes the school from the stored checkout intent", async () => {
  const resolved: unknown[] = [];
  const txRef = "edu_test_status_reference_001";
  const app = buildApp({ ...config, paychanguSecretKey: "paychangu_test_secret" }, false, tenantDependencies("school_owner", {
    readPayChanguCheckoutIntent: async (input) => {
      assert.equal(input.txRef, txRef);
      return { schoolId, status: "confirmed" };
    },
    confirmPayChanguPayment: async () => ({ status: "confirmed" }),
    resolveTenantContext: async (input) => {
      resolved.push(input);
      return { userId: input.authenticatedUserId, schoolId: input.requestedSchoolId, membershipId, role: "school_owner" };
    },
  }));
  try {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/payments/paychangu/status/${txRef}`,
      headers: { authorization: "Bearer valid.subscription.access.token" },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().data, { status: "confirmed", txRef });
    assert.deepEqual(resolved, [{
      authenticatedUserId: userId,
      requestedSchoolId: schoolId,
      accessToken: "valid.subscription.access.token",
    }]);
  } finally {
    await app.close();
  }
});

test("PayChangu status denies a school member who is not an owner or administrator", async () => {
  let confirmationCalled = false;
  const app = buildApp({ ...config, paychanguSecretKey: "paychangu_test_secret" }, false, tenantDependencies("teacher", {
    readPayChanguCheckoutIntent: async () => ({ schoolId, status: "confirmed" }),
    confirmPayChanguPayment: async () => { confirmationCalled = true; return { status: "confirmed" }; },
  }));
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/payments/paychangu/status/edu_test_status_reference_002",
      headers: { authorization: "Bearer valid.subscription.access.token" },
    });
    assert.equal(response.statusCode, 403);
    assert.equal(confirmationCalled, false);
  } finally {
    await app.close();
  }
});

test("PayChangu status rejects malformed transaction references before reading checkout data", async () => {
  let readerCalled = false;
  const app = buildApp({ ...config, paychanguSecretKey: "paychangu_test_secret" }, false, tenantDependencies("school_owner", {
    readPayChanguCheckoutIntent: async () => { readerCalled = true; return { schoolId, status: "confirmed" }; },
    confirmPayChanguPayment: async () => ({ status: "confirmed" }),
  }));
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/payments/paychangu/status/invalid",
      headers: { authorization: "Bearer valid.subscription.access.token" },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(readerCalled, false);
  } finally {
    await app.close();
  }
});

test("PayChangu webhook rejects unsigned or incorrectly signed requests", async () => {
  const app = buildApp({
    ...config,
    paychanguWebhookSecret: "w".repeat(32),
  }, false);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments/paychangu/webhook",
      payload: { tx_ref: "edu_test_reference_123", status: "success" },
    });
    assert.equal(response.statusCode, 401);
  } finally { await app.close(); }
});


test("PayChangu browser callback redirects with the transaction reference but does not confirm payment", async () => {
  const app = buildApp(config, false);
  try {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/payments/paychangu/callback?tx_ref=edu_test_callback_0001&schoolId=${schoolId}`,
    });
    assert.equal(response.statusCode, 303);
    assert.equal(response.headers.location, "http://localhost:5173/?page=Subscription&payment=return&tx_ref=edu_test_callback_0001&schoolId=30000000-0000-4000-8000-000000000001");
  } finally { await app.close(); }
});

test("PayChangu callback never accepts a caller-supplied redirect destination", async () => {
  const app = buildApp(config, false);
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/payments/paychangu/callback?tx_ref=invalid&next=https://evil.example",
    });
    assert.equal(response.statusCode, 303);
    assert.equal(response.headers.location, "http://localhost:5173/?page=Subscription&payment=return");
  } finally { await app.close(); }
});
