import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { buildApp as buildApiApp, type ApiDependencies } from "../src/app.js";
import { readConfig, type ApiConfig } from "../src/config.js";
import { createParentAttemptKey } from "../src/domain/parent-access.js";
import { createTenantContextResolver, hasSchoolPermission } from "../../../packages/contracts/src/authorization.js";
import { SCHOOL_ROLES, SCHOOL_STATUSES } from "../../../packages/contracts/src/identity.js";
import {
  canReadSchoolProfile,
  parseSchoolProfile,
  SCHOOL_PROFILE_STATUSES,
} from "../src/domain/school-profile.js";
import { TENANT_SCHOOL_ROLES } from "../src/domain/tenant-authorization.js";

const config: ApiConfig = {
  port: 4000,
  host: "127.0.0.1",
  webOrigins: ["http://localhost:5173"],
  trustedProxies: [],
  paychanguMode: "test",
  supabaseSecretKey: "sb_secret_test_parent_pin_pepper",
};

const buildApp = (
  appConfig: typeof config,
  logger: boolean | object = true,
  dependencies: ApiDependencies = {},
) => buildApiApp(appConfig, logger, {
  checkSchoolEntitlement: async () => ({ allowed: true, enforcementEnabled: false, reason: "test_default" }),
  ...dependencies,
});

test("PayChangu fee callback preserves the Parent Portal return target", async () => {
  const callbackConfig = { ...config, apiPublicUrl: "https://edumanager-api-live.onrender.com" } as ApiConfig;
  const app = buildApp(callbackConfig, false);
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/payments/paychangu/fee/callback?txRef=fee_12345678901234567890&portal=parent",
    });
    assert.equal(response.statusCode, 303);
    const location = new URL(response.headers.location as string);
    assert.equal(location.pathname, "/api/v1/payments/paychangu/fee/return");
    assert.equal(location.searchParams.get("txRef"), "fee_12345678901234567890");
    assert.equal(location.searchParams.get("portal"), "parent");
  } finally {
    await app.close();
  }
});

test("Parent fee return redirects to the SPA entry point instead of a nested path", async () => {
  const returnConfig = { ...config, webOrigins: ["https://edumanager-web-mvtd.onrender.com"] } as ApiConfig;
  const app = buildApp(returnConfig, false);
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/payments/paychangu/fee/return?txRef=invalid&portal=parent",
    });
    assert.equal(response.statusCode, 303);
    const location = new URL(response.headers.location as string);
    assert.equal(location.origin, "https://edumanager-web-mvtd.onrender.com");
    assert.equal(location.pathname, "/");
    assert.equal(location.searchParams.get("portal"), "parent");
  } finally {
    await app.close();
  }
});

test("GET /health returns a healthy API response", async () => {
  const app = buildApp(config, false);
  try {
    const response = await app.inject({ method: "GET", url: "/health" });
    assert.equal(response.statusCode, 200);
    const body = response.json();
    assert.equal(body.status, "ok");
    assert.equal(body.service, "edumanager-api");
    assert.ok(Number.isNaN(Date.parse(body.timestamp)) === false);
  } finally {
    await app.close();
  }
});

test("GET /api/v1 returns API identity and version", async () => {
  const app = buildApp(config, false);
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      name: "EduManager API", version: "0.1.0", status: "foundation",
    });
  } finally {
    await app.close();
  }
});

test("unknown routes return a consistent 404 response", async () => {
  const app = buildApp(config, false);
  try {
    const response = await app.inject({ method: "GET", url: "/does-not-exist" });
    assert.equal(response.statusCode, 404);
    assert.equal(response.json().error, "Not Found");
  } finally {
    await app.close();
  }
});

test("PayChangu Connect callback returns to the authenticated Finance workspace route", async () => {
  const app = buildApp(config, false);
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/payments/paychangu/connect/callback",
    });
    assert.equal(response.statusCode, 303);
    const destination = new URL(String(response.headers.location));
    assert.equal(destination.pathname, "/");
    assert.equal(destination.searchParams.get("page"), "Finance");
    assert.equal(destination.searchParams.get("workspace"), "school");
    assert.equal(destination.searchParams.get("paychangu"), "error");
  } finally {
    await app.close();
  }
});

test("parent access verification validates inputs and does not cache responses", async () => {
  const app = buildApp(config, false);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/parent/access/verify",
      payload: { studentIdNumber: "STU-001", accessCode: "short" },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers.pragma, "no-cache");
  } finally {
    await app.close();
  }
});

test("parent access verification fails closed when no trusted verifier is configured", async () => {
  const app = buildApp(config, false);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/parent/access/verify",
      payload: { studentIdNumber: "STU-001", accessCode: "123456" },
    });
    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), {
      error: "Service Unavailable",
      message: "Parent access is not configured.",
    });
  } finally {
    await app.close();
  }
});

test("parent access verification returns the full dashboard after creating a short-lived HttpOnly session", async () => {
  const calls: Array<{ studentIdNumber: string; codeHash: string; attemptKey: string; sessionHash: string }> = [];
  let readHash = "";
  const app = buildApp(config, false, {
    verifyParentAccess: async (input) => {
      calls.push(input);
      return { verified: true };
    },
    readParentPortalSession: async (sessionHash) => {
      readHash = sessionHash;
      return {
        student: { name: "Example Student", studentIdNumber: "STU-001", schoolName: "Example School" },
        fees: { currency: "MWK", totalBilled: 95000, outstanding: 70000, totalPaid: 25000, payments: [], invoices: [], available: true },
        results: [{ examination: "Term 1", subjects: [] }],
        notices: [{ title: "School opens", body: "Monday", category: "general", pinned: true, publishedAt: "2026-01-01" }],
        resultsAvailable: true,
      };
    },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/parent/access/verify",
      remoteAddress: "192.0.2.10",
      payload: { studentIdNumber: " STU-001 ", accessCode: " 123456 " },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers.pragma, "no-cache");
    assert.match(String(response.headers["set-cookie"] || ""), /^edumanager_parent_session=[A-Za-z0-9_-]{43}; HttpOnly; Secure; SameSite=None; Path=\/api\/v1\/parent; Max-Age=28800$/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].studentIdNumber, "STU-001");
    assert.match(calls[0].codeHash, /^[0-9a-f]{64}$/);
    assert.notEqual(calls[0].codeHash, "123456");
    assert.equal(calls[0].attemptKey, createParentAttemptKey("STU-001", "192.0.2.10"));
    assert.notEqual(calls[0].attemptKey, createParentAttemptKey("STU-001", "192.0.2.11"));
    assert.match(calls[0].sessionHash, /^[0-9a-f]{64}$/);
    assert.equal(readHash, calls[0].sessionHash);
    assert.equal(response.json().data.fees.totalBilled, 95000);
    assert.equal(response.json().data.results[0].examination, "Term 1");
    assert.equal(response.json().data.notices[0].title, "School opens");
  } finally {
    await app.close();
  }
});

test("parent verification revokes the new session and fails closed if dashboard lookup is unavailable", async () => {
  let revokedHash = "";
  const app = buildApp(config, false, {
    verifyParentAccess: async () => ({ verified: true }),
    readParentPortalSession: async () => null,
    revokeParentPortalSession: async (sessionHash) => { revokedHash = sessionHash; return true; },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/parent/access/verify",
      payload: { studentIdNumber: "STU-001", accessCode: "123456" },
    });
    assert.equal(response.statusCode, 503);
    assert.match(revokedHash, /^[0-9a-f]{64}$/);
    assert.equal(response.headers["set-cookie"], undefined);
  } finally {
    await app.close();
  }
});

test("parent access verification returns a generic denial for unknown credentials", async () => {
  const app = buildApp(config, false, { verifyParentAccess: async () => null });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/parent/access/verify",
      payload: { studentIdNumber: "STU-001", accessCode: "123456" },
    });
    assert.equal(response.statusCode, 401);
    assert.equal(response.json().message, "The student ID number or Parent Access Code is incorrect.");
  } finally {
    await app.close();
  }
});


 
test("parent verification returns a generic denial without exposing student details", async () => {
  const app = buildApp(config, false, {
    verifyParentAccess: async () => ({
      verified: false,
      limited: false,
      student: { name: "Private Student Name" },
    }),
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/parent/access/verify",
      payload: { studentIdNumber: "STU-001", accessCode: "123456" },
    });
    assert.equal(response.statusCode, 401);
    assert.equal(response.json().message, "The student ID number or Parent Access Code is incorrect.");
    assert.equal(JSON.stringify(response.json()).includes("Private Student Name"), false);
  } finally {
    await app.close();
  }
});


test("parent access verification applies the database rate-limit response", async () => {
  const app = buildApp(config, false, {
    verifyParentAccess: async () => ({ verified: false, limited: true }),
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/parent/access/verify",
      payload: { studentIdNumber: "STU-001", accessCode: "123456" },
    });
    assert.equal(response.statusCode, 429);
    assert.equal(response.headers["retry-after"], "900");
    assert.equal(response.headers["cache-control"], "no-store");
  } finally {
    await app.close();
  }
});

test("parent session lookup hashes the HttpOnly cookie token before reading", async () => {
  let receivedHash = "";
  const token = "a".repeat(43);
  const app = buildApp(config, false, {
    readParentPortalSession: async (sessionHash) => {
      receivedHash = sessionHash;
      return { student: { name: "Example Student" }, fees: { currency: "MWK", outstanding: null, totalPaid: null, payments: [], available: false }, results: [] };
    },
  });
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/parent/session",
      headers: { cookie: `edumanager_parent_session=${token}` },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.match(receivedHash, /^[0-9a-f]{64}$/);
    assert.notEqual(receivedHash, token);
  } finally {
    await app.close();
  }
});

test("parent sign-out revokes the hashed session and clears the cookie", async () => {
  let receivedHash = "";
  const token = "b".repeat(43);
  const app = buildApp(config, false, {
    revokeParentPortalSession: async (sessionHash) => { receivedHash = sessionHash; return true; },
  });
  try {
    const response = await app.inject({
      method: "DELETE",
      url: "/api/v1/parent/session",
      headers: { cookie: `edumanager_parent_session=${token}` },
    });
    assert.equal(response.statusCode, 200);
    assert.match(receivedHash, /^[0-9a-f]{64}$/);
    assert.notEqual(receivedHash, token);
    assert.match(String(response.headers["set-cookie"] || ""), /Max-Age=0/);
  } finally {
    await app.close();
  }
});


test("parent fee checkout rejects requests from untrusted origins", async () => {
  let called = false;
  const app = buildApp(config, false, {
    createParentSchoolFeePayChanguCheckoutIntent: async () => { called = true; return {}; },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/parent/fee-checkout",
      headers: { origin: "https://malicious.example", cookie: `edumanager_parent_session=${"a".repeat(43)}` },
      payload: { amount: 5000, requestId: "a0000000-0000-4000-8000-000000000001" },
    });
    assert.equal(response.statusCode, 403);
    assert.equal(called, false);
  } finally {
    await app.close();
  }
});

test("parent fee checkout requires an active parent session", async () => {
  const app = buildApp(config, false, {
    createParentSchoolFeePayChanguCheckoutIntent: async () => {
      throw new Error("must not be called without a parent session");
    },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/parent/fee-checkout",
      headers: { origin: "http://localhost:5173" },
      payload: { amount: 5000, requestId: "a0000000-0000-4000-8000-000000000001" },
    });
    assert.equal(response.statusCode, 401);
    assert.equal(response.headers["cache-control"], "no-store");
  } finally {
    await app.close();
  }
});

test("parent fee checkout rejects invalid amounts before creating an intent", async () => {
  let called = false;
  const app = buildApp(config, false, {
    createParentSchoolFeePayChanguCheckoutIntent: async () => {
      called = true;
      throw new Error("must not be called for an invalid amount");
    },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/parent/fee-checkout",
      headers: { origin: "http://localhost:5173", cookie: `edumanager_parent_session=${"a".repeat(43)}` },
      payload: { amount: 0, requestId: "a0000000-0000-4000-8000-000000000001" },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(called, false);
  } finally {
    await app.close();
  }
});

test("parent access-code issuance requires staff authentication and returns the code only once", async () => {
  const schoolId = "d0000000-0000-4000-8000-000000000004";
  const studentId = "e0000000-0000-4000-8000-000000000005";
  const guardianId = "f0000000-0000-4000-8000-000000000006";
  const userId = "b0000000-0000-4000-8000-000000000002";
  const calls: Array<{ schoolId: string; studentId: string; guardianId: string; codeHash: string; accessToken: string }> = [];
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, userStatus: "active", accessToken: "valid.access.token.value" }),
    resolveTenantContext: async () => ({
      userId, schoolId, membershipId: "c0000000-0000-4000-8000-000000000003",
      role: "school_admin", permissions: ["students:read", "students:write"],
    }),
    issueParentAccessCode: async (input) => {
      calls.push(input);
      return "a0000000-0000-4000-8000-000000000001";
    },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${schoolId}/students/${studentId}/guardians/${guardianId}/parent-access-code`,
      headers: { authorization: "Bearer valid.access.token.value" },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(response.headers["cache-control"], "no-store");
    const body = response.json().data;
    assert.equal(body.id, "a0000000-0000-4000-8000-000000000001");
    assert.match(body.code, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(calls.length, 1);
    assert.deepEqual({
      schoolId: calls[0].schoolId, studentId: calls[0].studentId,
      guardianId: calls[0].guardianId, accessToken: calls[0].accessToken,
    }, { schoolId, studentId, guardianId, accessToken: "valid.access.token.value" });
    assert.match(calls[0].codeHash, /^[0-9a-f]{64}$/);
    assert.notEqual(calls[0].codeHash, body.code);
  } finally {
    await app.close();
  }
});

test("parent access-code issuance is denied without students:write permission", async () => {
  const schoolId = "d0000000-0000-4000-8000-000000000004";
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId: "b0000000-0000-4000-8000-000000000002", userStatus: "active", accessToken: "valid.access.token.value" }),
    resolveTenantContext: async () => ({
      userId: "b0000000-0000-4000-8000-000000000002", schoolId,
      membershipId: "c0000000-0000-4000-8000-000000000003",
      role: "teacher", permissions: ["students:read"],
    }),
    issueParentAccessCode: async () => { throw new Error("must not be called"); },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${schoolId}/students/e0000000-0000-4000-8000-000000000005/guardians/f0000000-0000-4000-8000-000000000006/parent-access-code`,
      headers: { authorization: "Bearer valid.access.token.value" },
    });
    assert.equal(response.statusCode, 403);
  } finally {
    await app.close();
  }
});

test("parent access-code revocation is school-scoped and permission-checked", async () => {
  const schoolId = "d0000000-0000-4000-8000-000000000004";
  const codeId = "a0000000-0000-4000-8000-000000000001";
  const calls: Array<{ schoolId: string; codeId: string; accessToken: string }> = [];
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId: "b0000000-0000-4000-8000-000000000002", userStatus: "active", accessToken: "valid.access.token.value" }),
    resolveTenantContext: async () => ({
      userId: "b0000000-0000-4000-8000-000000000002", schoolId,
      membershipId: "c0000000-0000-4000-8000-000000000003",
      role: "school_admin", permissions: ["students:write"],
    }),
    revokeParentAccessCode: async (input) => { calls.push(input); return true; },
  });
  try {
    const response = await app.inject({
      method: "DELETE",
      url: `/api/v1/schools/${schoolId}/parent-access-codes/${codeId}`,
      headers: { authorization: "Bearer valid.access.token.value" },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().data, { revoked: true });
    assert.deepEqual(calls, [{ schoolId, codeId, accessToken: "valid.access.token.value" }]);
  } finally {
    await app.close();
  }
});

test("readConfig parses comma-separated allowed web origins and trusted proxies", () => {
  const parsed = readConfig({
    API_PORT: "4100",
    API_HOST: "127.0.0.1",
    WEB_ORIGIN: "http://localhost:5173,https://school.example",
    TRUSTED_PROXIES: "127.0.0.1,10.0.0.0/8,2001:db8::/32",
  });
  assert.equal(parsed.port, 4100);
  assert.deepEqual(parsed.webOrigins, ["http://localhost:5173", "https://school.example"]);
  assert.deepEqual(parsed.trustedProxies, ["127.0.0.1", "10.0.0.0/8", "2001:db8::/32"]);
});

test("readConfig rejects an invalid API port", () => {
  assert.throws(() => readConfig({ API_PORT: "70000" }), /API_PORT/);
});

test("readConfig rejects non-HTTP web origins", () => {
  assert.throws(() => readConfig({ WEB_ORIGIN: "javascript:alert(1)" }), /WEB_ORIGIN/);
});

test("readConfig rejects web URLs that are not bare origins", () => {
  for (const value of [
    "https://school.example/path",
    "https://school.example/?next=/admin",
    "https://user:pass@school.example",
    "https://school.example/#fragment",
  ]) {
    assert.throws(() => readConfig({ WEB_ORIGIN: value }), /WEB_ORIGIN/);
  }
});

test("readConfig rejects invalid trusted proxy entries", () => {
  assert.throws(() => readConfig({ TRUSTED_PROXIES: "proxy.internal" }), /TRUSTED_PROXIES/);
  assert.throws(() => readConfig({ TRUSTED_PROXIES: "192.168.1.1/33" }), /TRUSTED_PROXIES/);
});

test("readConfig defaults to trusting no forwarded proxy headers", () => {
  assert.deepEqual(readConfig({}).trustedProxies, []);
});

test("unapproved CORS origins do not receive credentialed CORS permission", async () => {
  const app = buildApp(config, false);
  try {
    const response = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://attacker.example" },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["access-control-allow-origin"], undefined);
  } finally {
    await app.close();
  }
});

test("GET /api/v1/me denies identity headers when no trusted auth adapter is configured", async () => {
  const app = buildApp(config, false);
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { "x-user-id": "forged-user", "x-school-id": "school-a" },
    });
    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.json(), {
      error: "Unauthorized",
      message: "Authentication is required.",
    });
  } finally {
    await app.close();
  }
});

test("GET /api/v1/me exposes only the global identity returned by the trusted adapter", async () => {
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({
      userId: "user-a",
      userStatus: "active",
      schoolId: "untrusted-extra-school",
      role: "school_owner",
    }),
  });
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/me" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { userId: "user-a" });
    assert.equal(response.headers["cache-control"], "no-store");
  } finally {
    await app.close();
  }
});

test("GET /api/v1/me snapshots accessor-backed identity fields exactly once", async () => {
  let userIdReads = 0;
  const principal = {
    get userId() {
      userIdReads += 1;
      return userIdReads === 1 ? "user-a" : "user-b";
    },
    get userStatus() {
      return "active";
    },
  };

  const app = buildApp(config, false, {
    authenticateRequest: async () => principal,
  });
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/me" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { userId: "user-a" });
    assert.equal(userIdReads, 1);
  } finally {
    await app.close();
  }
});

test("GET /api/v1/me rejects principals whose identity accessors throw", async () => {
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({
      get userId(): string {
        throw new Error("private principal getter detail");
      },
      userStatus: "active",
    }),
  });
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/me" });
    assert.equal(response.statusCode, 401);
    assert.equal(response.json().error, "Unauthorized");
    assert.equal(JSON.stringify(response.json()).includes("private principal getter detail"), false);
  } finally {
    await app.close();
  }
});

test("GET /api/v1/me rejects missing, malformed, blank and inactive principals", async () => {
  const invalidPrincipals: unknown[] = [
    null,
    undefined,
    {},
    { userId: "", userStatus: "active" },
    { userId: " user-a", userStatus: "active" },
    { userId: "user-a", userStatus: "disabled" },
  ];

  for (const principal of invalidPrincipals) {
    const app = buildApp(config, false, {
      authenticateRequest: async () => principal,
    });
    try {
      const response = await app.inject({ method: "GET", url: "/api/v1/me" });
      assert.equal(response.statusCode, 401);
      assert.equal(response.json().error, "Unauthorized");
    } finally {
      await app.close();
    }
  }
});

test("GET /api/v1/me normalizes authentication adapter failures and ignores adapter HTTP statuses", async () => {
  const app = buildApp(config, false, {
    authenticateRequest: async () => {
      throw Object.assign(new Error("private session token detail"), { statusCode: 403 });
    },
  });
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/me" });
    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), {
      error: "Service Unavailable",
      message: "Authentication is temporarily unavailable.",
    });
    assert.equal(JSON.stringify(response.json()).includes("private session token detail"), false);
  } finally {
    await app.close();
  }
});



test("API tenant roles stay aligned with the shared identity contract", () => {
  assert.deepEqual(TENANT_SCHOOL_ROLES, SCHOOL_ROLES);
});

test("school context route requires a configured membership resolver", async () => {
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId: "user-a", userStatus: "active" }),
  });
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/schools/school-a/context",
    });
    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), {
      error: "Service Unavailable",
      message: "School access is not configured.",
    });
  } finally {
    await app.close();
  }
});

test("school context route requires authentication before membership resolution", async () => {
  let resolverCalled = false;
  const app = buildApp(config, false, {
    resolveTenantContext: async () => {
      resolverCalled = true;
      return {
        userId: "user-a",
        schoolId: "school-a",
        membershipId: "membership-a",
        role: "school_admin",
      };
    },
  });
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/schools/school-a/context",
      headers: { "x-user-id": "user-a", "x-school-id": "school-a" },
    });
    assert.equal(response.statusCode, 401);
    assert.equal(resolverCalled, false);
  } finally {
    await app.close();
  }
});

test("school context resolver receives only authenticated identity and requested path scope", async () => {
  const resolverCalls: Array<{ authenticatedUserId: string; requestedSchoolId: string }> = [];
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({
      userId: "user-a",
      userStatus: "active",
      schoolId: "forged-school",
      role: "school_owner",
    }),
    resolveTenantContext: async (input) => {
      resolverCalls.push(input);
      return {
        userId: input.authenticatedUserId,
        schoolId: input.requestedSchoolId,
        membershipId: "membership-a",
        role: "teacher",
        platformRole: "platform_owner",
        permissions: ["*"],
      };
    },
  });
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/schools/school-a/context?schoolId=school-c",
      headers: { "x-school-id": "school-b" },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { schoolId: "school-a", role: "teacher" });
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(resolverCalls, [{
      authenticatedUserId: "user-a",
      requestedSchoolId: "school-a",
    }]);
  } finally {
    await app.close();
  }
});

test("school context route snapshots resolver context fields exactly once", async () => {
  const reads = { userId: 0, schoolId: 0, membershipId: 0, role: 0 };
  const resolverContext = {
    get userId() {
      reads.userId += 1;
      return reads.userId === 1 ? "user-a" : "user-b";
    },
    get schoolId() {
      reads.schoolId += 1;
      return reads.schoolId === 1 ? "school-a" : "school-b";
    },
    get membershipId() {
      reads.membershipId += 1;
      return reads.membershipId === 1 ? "membership-a" : "";
    },
    get role() {
      reads.role += 1;
      return reads.role === 1 ? "teacher" : "school_owner";
    },
  };

  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId: "user-a", userStatus: "active" }),
    resolveTenantContext: async () => resolverContext,
  });
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/schools/school-a/context",
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { schoolId: "school-a", role: "teacher" });
    assert.deepEqual(reads, { userId: 1, schoolId: 1, membershipId: 1, role: 1 });
  } finally {
    await app.close();
  }
});

test("school context route rejects resolver results whose accessors throw", async () => {
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId: "user-a", userStatus: "active" }),
    resolveTenantContext: async () => ({
      userId: "user-a",
      schoolId: "school-a",
      membershipId: "membership-a",
      get role(): string {
        throw new Error("private tenant context getter detail");
      },
    }),
  });
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/schools/school-a/context",
    });
    assert.equal(response.statusCode, 403);
    assert.deepEqual(response.json(), {
      error: "Forbidden",
      message: "You do not have access to this school.",
    });
    assert.equal(JSON.stringify(response.json()).includes("private tenant context getter detail"), false);
  } finally {
    await app.close();
  }
});

test("school context route rejects mismatched or malformed resolver results", async () => {
  const invalidContexts: unknown[] = [
    null,
    [],
    {},
    { userId: "user-b", schoolId: "school-a", membershipId: "membership-a", role: "teacher" },
    { userId: "user-a", schoolId: "school-b", membershipId: "membership-a", role: "teacher" },
    { userId: "user-a", schoolId: "school-a", membershipId: " ", role: "teacher" },
    { userId: "user-a", schoolId: "school-a", membershipId: "membership-a", role: "platform_owner" },
  ];

  for (const context of invalidContexts) {
    const app = buildApp(config, false, {
      authenticateRequest: async () => ({ userId: "user-a", userStatus: "active" }),
      resolveTenantContext: async () => context,
    });
    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/schools/school-a/context",
      });
      assert.equal(response.statusCode, 403);
      assert.deepEqual(response.json(), {
        error: "Forbidden",
        message: "You do not have access to this school.",
      });
    } finally {
      await app.close();
    }
  }
});

test("school context route rejects malformed requested school identifiers", async () => {
  let resolverCalled = false;
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId: "user-a", userStatus: "active" }),
    resolveTenantContext: async () => {
      resolverCalled = true;
      return null;
    },
  });
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/schools/%20/context",
    });
    assert.equal(response.statusCode, 400);
    assert.equal(resolverCalled, false);
  } finally {
    await app.close();
  }
});

test("school membership resolver normalizes persistence failures and ignores database HTTP statuses", async () => {
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId: "user-a", userStatus: "active" }),
    resolveTenantContext: async () => {
      throw Object.assign(new Error("private membership query details"), { statusCode: 403 });
    },
  });
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/schools/school-a/context",
    });
    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), {
      error: "Service Unavailable",
      message: "School access is temporarily unavailable.",
    });
    assert.equal(JSON.stringify(response.json()).includes("private membership query details"), false);
  } finally {
    await app.close();
  }
});


test("school context route composes trusted membership snapshots and denies another school", async () => {
  const userId = "a0000000-0000-4000-8000-000000000001";
  const schoolA = "00000000-0000-4000-8000-000000000002";
  const schoolB = "00000000-0000-4000-8000-000000000003";
  const membershipId = "00000000-0000-4000-8000-000000000004";
  const readerCalls: Array<{ authenticatedUserId: string; requestedSchoolId: string }> = [];

  const resolveTenantContext = createTenantContextResolver({
    loadTenantMembership: async (input) => {
      readerCalls.push(input);
      if (input.authenticatedUserId !== userId || input.requestedSchoolId !== schoolA) {
        return null;
      }

      return {
        user: { id: userId, status: "active" },
        school: { id: schoolA, status: "active" },
        membership: {
          id: membershipId,
          userId,
          schoolId: schoolA,
          role: "teacher",
          status: "active",
        },
      };
    },
  });

  const app = buildApp(config, false, {
    authenticateRequest: async () => ({
      userId,
      userStatus: "active",
      schoolId: schoolB,
      role: "school_owner",
    }),
    resolveTenantContext,
  });

  try {
    const schoolAResponse = await app.inject({
      method: "GET",
      url: `/api/v1/schools/${schoolA}/context?schoolId=${schoolB}`,
      headers: { "x-school-id": schoolB },
    });
    assert.equal(schoolAResponse.statusCode, 200);
    assert.deepEqual(schoolAResponse.json(), { schoolId: schoolA, role: "teacher" });

    const schoolBResponse = await app.inject({
      method: "GET",
      url: `/api/v1/schools/${schoolB}/context?schoolId=${schoolA}`,
      headers: { "x-school-id": schoolA },
    });
    assert.equal(schoolBResponse.statusCode, 403);
    assert.deepEqual(schoolBResponse.json(), {
      error: "Forbidden",
      message: "You do not have access to this school.",
    });

    assert.deepEqual(readerCalls, [
      { authenticatedUserId: userId, requestedSchoolId: schoolA },
      { authenticatedUserId: userId, requestedSchoolId: schoolB },
    ]);
  } finally {
    await app.close();
  }
});

const sampleSchoolProfile = {
  id: "school-a",
  name: "Day Star Academy",
  slug: "day-star-academy",
  countryCode: "MW",
  timezone: "Africa/Blantyre",
  status: "active",
};

test("school-profile read roles and statuses stay aligned with shared contracts", () => {
  for (const role of SCHOOL_ROLES) {
    assert.equal(
      canReadSchoolProfile(role),
      hasSchoolPermission(role, "school:read"),
      `school:read permission mismatch for ${role}`,
    );
  }
  assert.deepEqual(SCHOOL_PROFILE_STATUSES, SCHOOL_STATUSES);
});

test("school profile parser snapshots an allowlisted record and enforces its tenant ID", () => {
  const reads = { id: 0, name: 0, slug: 0, countryCode: 0, timezone: 0, status: 0 };
  const record = {
    get id() { reads.id += 1; return "school-a"; },
    get name() { reads.name += 1; return "Day Star Academy"; },
    get slug() { reads.slug += 1; return "day-star-academy"; },
    get countryCode() { reads.countryCode += 1; return "MW"; },
    get timezone() { reads.timezone += 1; return "Africa/Blantyre"; },
    get status() { reads.status += 1; return "active"; },
    privateInternalField: "must not be returned",
  };

  assert.deepEqual(parseSchoolProfile(record, "school-a"), sampleSchoolProfile);
  assert.deepEqual(reads, {
    id: 1, name: 1, slug: 1, countryCode: 1, timezone: 1, status: 1,
  });
  assert.equal(parseSchoolProfile({ ...sampleSchoolProfile, id: "school-b" }, "school-a"), null);
  assert.equal(parseSchoolProfile({ ...sampleSchoolProfile, slug: "Bad Slug" }, "school-a"), null);
  assert.equal(parseSchoolProfile({ ...sampleSchoolProfile, countryCode: "mal" }, "school-a"), null);
  assert.equal(parseSchoolProfile({ ...sampleSchoolProfile, timezone: " " }, "school-a"), null);
  assert.equal(parseSchoolProfile({ ...sampleSchoolProfile, status: "deleted" }, "school-a"), null);
});

test("GET school profile reads only through the authenticated tenant context", async () => {
  const readerContexts: unknown[] = [];
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({
      userId: "user-a",
      userStatus: "active",
      schoolId: "forged-school",
      role: "school_owner",
    }),
    resolveTenantContext: async (input) => ({
      userId: input.authenticatedUserId,
      schoolId: input.requestedSchoolId,
      membershipId: "membership-a",
      role: "teacher",
    }),
    readSchoolProfile: async (context) => {
      readerContexts.push(context);
      return { ...sampleSchoolProfile, privateInternalField: "must not leak" };
    },
  });

  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/schools/school-a/profile?schoolId=school-b",
      headers: { "x-school-id": "school-b", "x-forwarded-host": "school-b.example" },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), sampleSchoolProfile);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(readerContexts, [{
      userId: "user-a",
      schoolId: "school-a",
      membershipId: "membership-a",
      role: "teacher",
    }]);
  } finally {
    await app.close();
  }
});

test("GET school profile denies roles without school:read before calling persistence", async () => {
  let readerCalls = 0;
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({
      userId: "user-a",
      userStatus: "active",
      role: "school_admin",
    }),
    resolveTenantContext: async (input) => ({
      userId: input.authenticatedUserId,
      schoolId: input.requestedSchoolId,
      membershipId: "membership-a",
      role: "student",
    }),
    readSchoolProfile: async () => {
      readerCalls += 1;
      return sampleSchoolProfile;
    },
  });

  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/schools/school-a/profile",
    });
    assert.equal(response.statusCode, 403);
    assert.equal(readerCalls, 0);
    assert.equal(response.json().error, "Forbidden");
  } finally {
    await app.close();
  }
});

test("GET school profile fails closed when its server-side reader is not configured", async () => {
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId: "user-a", userStatus: "active" }),
    resolveTenantContext: async (input) => ({
      userId: input.authenticatedUserId,
      schoolId: input.requestedSchoolId,
      membershipId: "membership-a",
      role: "school_admin",
    }),
  });

  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/schools/school-a/profile",
    });
    assert.equal(response.statusCode, 503);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(response.json(), {
      error: "Service Unavailable",
      message: "School profile access is not configured.",
    });
  } finally {
    await app.close();
  }
});

test("GET school profile returns not found without exposing persistence details", async () => {
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId: "user-a", userStatus: "active" }),
    resolveTenantContext: async (input) => ({
      userId: input.authenticatedUserId,
      schoolId: input.requestedSchoolId,
      membershipId: "membership-a",
      role: "school_admin",
    }),
    readSchoolProfile: async () => null,
  });

  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/schools/school-a/profile",
    });
    assert.equal(response.statusCode, 404);
    assert.equal(response.headers["cache-control"], "no-store");
  } finally {
    await app.close();
  }
});

test("GET school profile rejects cross-tenant and malformed reader results", async () => {
  const invalidProfiles = [
    { ...sampleSchoolProfile, id: "school-b", name: "Private School B" },
    { ...sampleSchoolProfile, slug: "INVALID SLUG" },
  ];

  for (const invalidProfile of invalidProfiles) {
    const app = buildApp(config, false, {
      authenticateRequest: async () => ({ userId: "user-a", userStatus: "active" }),
      resolveTenantContext: async (input) => ({
        userId: input.authenticatedUserId,
        schoolId: input.requestedSchoolId,
        membershipId: "membership-a",
        role: "school_admin",
      }),
      readSchoolProfile: async () => invalidProfile,
    });

    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/schools/school-a/profile",
      });
      assert.equal(response.statusCode, 503);
      assert.equal(JSON.stringify(response.json()).includes("Private School B"), false);
    } finally {
      await app.close();
    }
  }
});

test("GET school profile normalizes reader failures and never returns private errors", async () => {
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId: "user-a", userStatus: "active" }),
    resolveTenantContext: async (input) => ({
      userId: input.authenticatedUserId,
      schoolId: input.requestedSchoolId,
      membershipId: "membership-a",
      role: "school_admin",
    }),
    readSchoolProfile: async () => {
      throw Object.assign(new Error("private database connection detail"), { statusCode: 403 });
    },
  });

  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/schools/school-a/profile",
    });
    assert.equal(response.statusCode, 503);
    assert.equal(JSON.stringify(response.json()).includes("private database connection detail"), false);
  } finally {
    await app.close();
  }
});



test("root route returns a lightweight service status response", async () => {
  const app = buildApp(config, false);
  try {
    const response = await app.inject({ method: "GET", url: "/" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      name: "EduManager API",
      status: "ok",
      health: "/health",
      api: "/api/v1",
    });
  } finally {
    await app.close();
  }
});


test("GET /api/v1/me/schools returns only the authenticated user's validated school memberships", async () => {
  const userId = "b0000000-0000-4000-8000-000000000002";
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId, userStatus: "active", accessToken: "valid.access.token.value" }),
    listUserSchools: async (receivedUserId, accessToken) => {
      assert.equal(receivedUserId, userId);
      assert.equal(accessToken, "valid.access.token.value");
      return [{
        id: "d0000000-0000-4000-8000-000000000004",
        name: "Day Star Academy",
        slug: "day-star-academy",
        schoolIdNumber: "SCH-12345678",
        role: "school_admin",
        countryCode: "MW",
        timezone: "Africa/Blantyre",
        status: "active",
      }];
    },
  });
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/me/schools" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      data: [{
        id: "d0000000-0000-4000-8000-000000000004",
        name: "Day Star Academy",
        slug: "day-star-academy",
        schoolIdNumber: "SCH-12345678",
        role: "school_admin",
        countryCode: "MW",
        timezone: "Africa/Blantyre",
        status: "active",
      }],
    });
    assert.equal(response.headers["cache-control"], "no-store");
  } finally {
    await app.close();
  }
});

test("GET /api/v1/me/schools denies unauthenticated requests", async () => {
  const app = buildApp(config, false, {
    listUserSchools: async () => [],
  });
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/me/schools" });
    assert.equal(response.statusCode, 401);
  } finally {
    await app.close();
  }
});


const financeUserId = "a1000000-0000-4000-8000-000000000001";
const financeSchoolId = "a2000000-0000-4000-8000-000000000002";
const financeStudentId = "a3000000-0000-4000-8000-000000000003";
const financeYearId = "a4000000-0000-4000-8000-000000000004";
const financeInvoiceId = "a5000000-0000-4000-8000-000000000005";

function financeDependencies(permissions: string[], overrides: Partial<ApiDependencies> = {}): ApiDependencies {
  return {
    authenticateRequest: async () => ({
      userId: financeUserId, authUserId: financeUserId, userStatus: "active", accessToken: "valid.finance.access.token",
    }),
    resolveTenantContext: async (input: { authenticatedUserId: string; requestedSchoolId: string }) => ({
      userId: input.authenticatedUserId,
      schoolId: input.requestedSchoolId,
      membershipId: "a6000000-0000-4000-8000-000000000006",
      role: "school_admin",
      permissions,
    }),
    ...overrides,
  };
}

test("SMS wallet and credit checkout endpoints stay unavailable while SMS is coming soon", async () => {
  const app = buildApp(config, false, financeDependencies(["notices:read", "notices:write"]));
  try {
    const wallet = await app.inject({
      method: "GET",
      url: `/api/v1/schools/${financeSchoolId}/sms-credits`,
    });
    assert.equal(wallet.statusCode, 503);
    assert.match(wallet.json().message, /coming soon/i);

    const checkout = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${financeSchoolId}/sms-credits/checkout`,
      payload: { credits: 100, requestId: "a6000000-0000-4000-8000-000000000006" },
    });
    assert.equal(checkout.statusCode, 503);
    assert.match(checkout.json().message, /coming soon/i);
  } finally {
    await app.close();
  }
});

test("GET finance invoices reads only the requested tenant and requires finance:read", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, financeDependencies(["finance:read"], {
    readFinanceBalances: async (input: unknown) => {
      calls.push(input);
      return [{ invoice_id: financeInvoiceId, outstanding_balance: 125000, currency_code: "MWK" }];
    },
  }));
  try {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/schools/${financeSchoolId}/finance/invoices?limit=25&offset=10`,
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(response.json().data, [
      { invoice_id: financeInvoiceId, outstanding_balance: 125000, currency_code: "MWK" },
    ]);
    assert.deepEqual(calls, [{
      schoolId: financeSchoolId, limit: 25, offset: 10, accessToken: "valid.finance.access.token",
    }]);
  } finally {
    await app.close();
  }
});

test("GET finance payments reads the resolved school's register and requires finance:read", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, financeDependencies(["finance:read"], {
    readFinancePayments: async (input: unknown) => {
      calls.push(input);
      return [{ id: "a7000000-0000-4000-8000-000000000007", receipt_number: "EDU-2026-00000001", status: "confirmed" }];
    },
  }));
  try {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/schools/${financeSchoolId}/finance/payments?limit=25&offset=10`,
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.json().data[0].receipt_number, "EDU-2026-00000001");
    assert.deepEqual(calls, [{
      schoolId: financeSchoolId, limit: 25, offset: 10, accessToken: "valid.finance.access.token",
    }]);
  } finally {
    await app.close();
  }
});

test("GET finance payments denies users without finance:read before persistence", async () => {
  let calls = 0;
  const app = buildApp(config, false, financeDependencies(["students:read"], {
    readFinancePayments: async () => { calls += 1; return []; },
  }));
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${financeSchoolId}/finance/payments`,
    });
    assert.equal(response.statusCode, 403);
    assert.equal(calls, 0);
  } finally {
    await app.close();
  }
});

test("GET finance invoices denies users without finance:read before persistence", async () => {
  let calls = 0;
  const app = buildApp(config, false, financeDependencies(["students:read"], {
    readFinanceBalances: async () => { calls += 1; return []; },
  }));
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${financeSchoolId}/finance/invoices`,
    });
    assert.equal(response.statusCode, 403);
    assert.equal(calls, 0);
  } finally {
    await app.close();
  }
});

test("POST finance invoice creation is retired in favour of class fee packages", async () => {
  let calls = 0;
  const app = buildApp(config, false, financeDependencies(["finance:write"], {
    createFinanceInvoiceDraft: async () => { calls += 1; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${financeSchoolId}/finance/invoices`,
      payload: { studentId: financeStudentId, academicYearId: financeYearId, lines: [{ description: "Tuition", quantity: 1, unitAmount: 125000 }] },
    });
    assert.equal(response.statusCode, 410);
    assert.match(response.json().message, /class fee structures and student account balances/i);
    assert.equal(calls, 0);
  } finally {
    await app.close();
  }
});

test("POST finance invoice creation still enforces finance:write", async () => {
  let calls = 0;
  const app = buildApp(config, false, financeDependencies(["finance:read"], {
    createFinanceInvoiceDraft: async () => { calls += 1; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${financeSchoolId}/finance/invoices`,
      payload: { studentId: financeStudentId, academicYearId: financeYearId, lines: [] },
    });
    assert.equal(response.statusCode, 403);
    assert.equal(calls, 0);
  } finally {
    await app.close();
  }
});

test("POST finance invoice issuing is retired without mutating historical records", async () => {
  let calls = 0;
  const app = buildApp(config, false, financeDependencies(["finance:write"], {
    issueFinanceInvoice: async () => { calls += 1; return true; },
  }));
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${financeSchoolId}/finance/invoices/${financeInvoiceId}/issue`,
    });
    assert.equal(response.statusCode, 410);
    assert.match(response.json().message, /invoice issuing is retired/i);
    assert.equal(calls, 0);
  } finally {
    await app.close();
  }
});

test("POST finance payments validates and records a permission-scoped payment", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, financeDependencies(["finance:write"], {
    recordFinancePayment: async (input: unknown) => {
      calls.push(input);
      return { payment_id: "a7000000-0000-4000-8000-000000000007", receipt_number: "EDU-2026-00000001" };
    },
  }));
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${financeSchoolId}/finance/payments`,
      payload: { invoiceId: financeInvoiceId, amount: 25000, paymentMethod: "cash", payerName: "Parent" },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().data.receipt_number, "EDU-2026-00000001");
    assert.deepEqual(calls, [{
      schoolId: financeSchoolId,
      invoiceId: financeInvoiceId,
      amount: 25000,
      paymentMethod: "cash",
      reference: "",
      payerName: "Parent",
      paidAt: null,
      notes: "",
      accessToken: "valid.finance.access.token",
    }]);
  } finally {
    await app.close();
  }
});

test("POST finance payments rejects invalid amounts and never calls persistence", async () => {
  let calls = 0;
  const app = buildApp(config, false, financeDependencies(["finance:write"], {
    recordFinancePayment: async () => { calls += 1; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${financeSchoolId}/finance/payments`,
      payload: { invoiceId: financeInvoiceId, amount: 100.123, paymentMethod: "cash" },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(calls, 0);
  } finally {
    await app.close();
  }
});


test("GET finance catalog reads categories and structures only for the resolved school", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, financeDependencies(["finance:read"], {
    readFinanceCatalog: async (input: unknown) => {
      calls.push(input);
      return {
        categories: [{ id: "category-a", code: "TUITION", name: "Tuition" }],
        structures: [{ id: "structure-a", name: "Annual tuition", amount: 50000, currency_code: "MWK" }],
      };
    },
  }));
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${financeSchoolId}/finance/catalog`,
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.json().data.categories[0].code, "TUITION");
    assert.equal(response.json().data.structures[0].currency_code, "MWK");
    assert.deepEqual(calls, [{
      schoolId: financeSchoolId, accessToken: "valid.finance.access.token",
    }]);
  } finally {
    await app.close();
  }
});

test("POST finance categories validates input and uses the resolved school", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, financeDependencies(["finance:write"], {
    createFinanceCategory: async (input: unknown) => {
      calls.push(input);
      return { category_id: "a7100000-0000-4000-8000-000000000007", code: "TUITION", name: "Tuition" };
    },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${financeSchoolId}/finance/categories`,
      payload: { code: "tuition", name: "Tuition", description: "School fees" },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().data.code, "TUITION");
    assert.deepEqual(calls, [{
      schoolId: financeSchoolId, code: "tuition", name: "Tuition",
      description: "School fees", accessToken: "valid.finance.access.token",
    }]);
  } finally {
    await app.close();
  }
});

test("POST finance structures validates amount and passes class and year scope", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, financeDependencies(["finance:write"], {
    createFinanceStructure: async (input: unknown) => {
      calls.push(input);
      return { structure_id: "a7200000-0000-4000-8000-000000000007", name: "Tuition", amount: 50000, currency_code: "MWK" };
    },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${financeSchoolId}/finance/structures`,
      payload: {
        academicYearId: financeYearId, classId: "a8000000-0000-4000-8000-000000000008",
        categoryId: "a7100000-0000-4000-8000-000000000007",
        name: "Standard 1 tuition", amount: 50000, dueDate: "2026-12-31", isMandatory: true,
      },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().data.currency_code, "MWK");
    assert.deepEqual(calls, [{
      schoolId: financeSchoolId, academicYearId: financeYearId,
      classId: "a8000000-0000-4000-8000-000000000008",
      categoryId: "a7100000-0000-4000-8000-000000000007",
      name: "Standard 1 tuition", amount: 50000, dueDate: "2026-12-31",
      isMandatory: true, accessToken: "valid.finance.access.token",
    }]);
  } finally {
    await app.close();
  }
});

test("POST finance structures rejects invalid amounts before persistence", async () => {
  let calls = 0;
  const app = buildApp(config, false, financeDependencies(["finance:write"], {
    createFinanceStructure: async () => { calls += 1; return {}; },
  }));
  try {
    const response = await app.inject({
      method: "POST", url: `/api/v1/schools/${financeSchoolId}/finance/structures`,
      payload: { academicYearId: financeYearId, categoryId: "a7100000-0000-4000-8000-000000000007", name: "Tuition", amount: -1 },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(calls, 0);
  } finally {
    await app.close();
  }
});


test("Founder provisioning rejects requests without a verified Auth subject", async () => {
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId: "03457799-8fc5-43f5-af03-1d357a38c5ae", userStatus: "active" }),
    provisionSchoolAsFounder: async () => ({ school_id: "00000000-0000-4000-8000-000000000001" }),
  });
  try {
    const response = await app.inject({ method: "POST", url: "/api/v1/platform/schools", payload: {} });
    assert.equal(response.statusCode, 403);
  } finally {
    await app.close();
  }
});

test("Founder provisioning requires a verified session and forwards its Auth subject to the private provisioner", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({
      userId: "03457799-8fc5-43f5-af03-1d357a38c5ae",
      authUserId: "0f010e28-cfeb-4bef-845c-fc548dc07167",
      userStatus: "active",
    }),
    provisionSchoolAsFounder: async (input) => {
      calls.push(input as unknown as Record<string, unknown>);
      return { school_id: "00000000-0000-4000-8000-000000000001", school_name: "Example School" };
    },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/platform/schools",
      payload: {
        requestId: "00000000-0000-4000-8000-000000000002",
        schoolName: "Example School",
        schoolType: "private",
      },
    });
    assert.equal(response.statusCode, 201);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].actorAuthUserId, "0f010e28-cfeb-4bef-845c-fc548dc07167");
    assert.equal(calls[0].schoolName, "Example School");
  } finally {
    await app.close();
  }
});


test("finance routes deny an otherwise authorised user when the subscription lacks finance entitlement", async () => {
  let reads = 0;
  const checks: unknown[] = [];
  const app = buildApp(config, false, financeDependencies(["finance:read"], {
    enforceSchoolEntitlements: true,
    checkSchoolEntitlement: async (input) => {
      checks.push(input);
      return { allowed: false, enforcementEnabled: true, reason: "entitlement_not_in_plan" };
    },
    readFinanceBalances: async () => { reads += 1; return []; },
  }));
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${financeSchoolId}/finance/invoices`,
    });
    assert.equal(response.statusCode, 403);
    assert.equal(response.json().code, "SUBSCRIPTION_ENTITLEMENT_REQUIRED");
    assert.deepEqual(checks, [{
      accessToken: "valid.finance.access.token", schoolId: financeSchoolId, entitlementKey: "finance_manual_recording",
    }]);
    assert.equal(reads, 0);
  } finally { await app.close(); }
});

test("school record routes map the requested resource to its canonical subscription entitlement", async () => {
  const checks: unknown[] = [];
  const app = buildApp(config, false, {
    enforceSchoolEntitlements: true,
    authenticateRequest: async () => ({
      userId: financeUserId, authUserId: financeUserId, userStatus: "active",
      accessToken: "valid.finance.access.token",
    }),
    resolveTenantContext: async (input) => ({
      userId: input.authenticatedUserId, schoolId: input.requestedSchoolId,
      membershipId: "a6000000-0000-4000-8000-000000000006",
      role: "school_admin", permissions: ["students:read", "academics:read"],
    }),
    checkSchoolEntitlement: async (input) => { checks.push(input); return { allowed: true }; },
    readSchoolRecords: async () => [],
  });
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${financeSchoolId}/records/academic-years`,
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(checks, [{
      accessToken: "valid.finance.access.token", schoolId: financeSchoolId, entitlementKey: "academics",
    }]);
  } finally { await app.close(); }
});

test("school record routes fail closed when the entitlement service is unavailable", async () => {
  let reads = 0;
  const app = buildApp(config, false, {
    enforceSchoolEntitlements: true,
    authenticateRequest: async () => ({
      userId: financeUserId, authUserId: financeUserId, userStatus: "active",
      accessToken: "valid.finance.access.token",
    }),
    resolveTenantContext: async (input) => ({
      userId: input.authenticatedUserId, schoolId: input.requestedSchoolId,
      membershipId: "a6000000-0000-4000-8000-000000000006",
      role: "school_admin", permissions: ["students:read"],
    }),
    checkSchoolEntitlement: async () => { throw new Error("private billing outage detail"); },
    readSchoolRecords: async () => { reads += 1; return []; },
  });
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${financeSchoolId}/records/students`,
    });
    assert.equal(response.statusCode, 503);
    assert.equal(response.json().message, "Subscription access could not be verified.");
    assert.equal(JSON.stringify(response.json()).includes("private billing outage detail"), false);
    assert.equal(reads, 0);
  } finally { await app.close(); }
});

test("subscription entitlement API checks remain bypassed by default until rollout is explicitly enabled", async () => {
  let checks = 0;
  let reads = 0;
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({
      userId: financeUserId, authUserId: financeUserId, userStatus: "active",
      accessToken: "valid.finance.access.token",
    }),
    resolveTenantContext: async (input) => ({
      userId: input.authenticatedUserId, schoolId: input.requestedSchoolId,
      membershipId: "a6000000-0000-4000-8000-000000000006",
      role: "school_admin", permissions: ["students:read"],
    }),
    checkSchoolEntitlement: async () => { checks += 1; return { allowed: false }; },
    readSchoolRecords: async () => { reads += 1; return []; },
  });
  try {
    const response = await app.inject({
      method: "GET", url: `/api/v1/schools/${financeSchoolId}/records/students`,
    });
    assert.equal(response.statusCode, 200);
    assert.equal(checks, 0);
    assert.equal(reads, 1);
  } finally { await app.close(); }
});


test("Founder Control Centre overview requires a verified Founder identity and is not cacheable", async () => {
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({
      userId: "founder-app-user", authUserId: "0f010e28-cfeb-4bef-845c-fc548dc07167", userStatus: "active",
    }),
    readPlatformControlCentreOverview: async () => ({
      schoolsTotal: 4, usersTotal: 20, studentsTotal: 100,
    }),
  });
  try {
    const response = await app.inject({
      method: "GET", url: "/api/v1/platform/control-centre/overview",
      headers: { authorization: "Bearer valid.access.token.value" },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.json().data.schoolsTotal, 4);
  } finally {
    await app.close();
  }
});

test("Founder platform user directory supports consecutive pages and bounded search", async () => {
  const calls: Array<{ actorAuthUserId: string; search?: string; limit: number; offset: number }> = [];
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({
      userId: "founder-app-user", authUserId: "0f010e28-cfeb-4bef-845c-fc548dc07167", userStatus: "active",
    }),
    listPlatformUsers: async (input) => {
      calls.push(input);
      return [{ userId: `user-at-${input.offset}`, email: `user-${input.offset}@example.invalid` }];
    },
  });
  try {
    const invalid = await app.inject({ method: "GET", url: "/api/v1/platform/users?limit=1000" });
    assert.equal(invalid.statusCode, 400);
    const headers = { authorization: "Bearer valid.access.token.value" };
    const firstPage = await app.inject({ method: "GET", url: "/api/v1/platform/users?search=Example&limit=25&offset=0", headers });
    const secondPage = await app.inject({ method: "GET", url: "/api/v1/platform/users?search=Example&limit=25&offset=50", headers });
    assert.equal(firstPage.statusCode, 200);
    assert.equal(secondPage.statusCode, 200);
    assert.equal(firstPage.headers["cache-control"], "no-store");
    assert.equal(firstPage.json().data[0].userId, "user-at-0");
    assert.equal(secondPage.json().data[0].userId, "user-at-50");
    assert.deepEqual(calls, [
      { actorAuthUserId: "0f010e28-cfeb-4bef-845c-fc548dc07167", search: "Example", limit: 25, offset: 0 },
      { actorAuthUserId: "0f010e28-cfeb-4bef-845c-fc548dc07167", search: "Example", limit: 25, offset: 50 },
    ]);
  } finally {
    await app.close();
  }
});

test("Founder audit explorer validates school filters and forwards read-only search", async () => {
  const calls: Array<{ actorAuthUserId: string; search?: string; schoolId?: string; limit: number; offset: number }> = [];
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({
      userId: "founder-app-user", authUserId: "0f010e28-cfeb-4bef-845c-fc548dc07167", userStatus: "active",
    }),
    listPlatformAuditEvents: async (input) => { calls.push(input); return []; },
  });
  try {
    const invalid = await app.inject({ method: "GET", url: "/api/v1/platform/audit-events?schoolId=not-a-uuid" });
    assert.equal(invalid.statusCode, 400);
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/platform/audit-events?search=student.created&schoolId=d0000000-0000-4000-8000-000000000004",
      headers: { authorization: "Bearer valid.access.token.value" },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(calls[0], {
      actorAuthUserId: "0f010e28-cfeb-4bef-845c-fc548dc07167",
      search: "student.created", schoolId: "d0000000-0000-4000-8000-000000000004", limit: 50, offset: 0,
    });
  } finally {
    await app.close();
  }
});

test("Founder Control Centre routes fail closed without an authenticated Founder subject", async () => {
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({ userId: "regular-user", userStatus: "active" }),
    readPlatformControlCentreOverview: async () => ({ shouldNotRun: true }),
  });
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/platform/control-centre/overview" });
    assert.equal(response.statusCode, 403);
    assert.equal(response.json().error, "Forbidden");
  } finally {
    await app.close();
  }
});


test("Founder audit explorer paginates without caching sensitive audit data", async () => {
  const calls: Array<{ actorAuthUserId: string; search?: string; schoolId?: string; limit: number; offset: number }> = [];
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({
      userId: "founder-app-user", authUserId: "0f010e28-cfeb-4bef-845c-fc548dc07167", userStatus: "active",
    }),
    listPlatformAuditEvents: async (input) => {
      calls.push(input);
      return [{ id: `event-at-${input.offset}`, action: "student.updated" }];
    },
  });
  try {
    const headers = { authorization: "Bearer valid.access.token.value" };
    const first = await app.inject({
      method: "GET", url: "/api/v1/platform/audit-events?search=student&limit=20&offset=0", headers,
    });
    const second = await app.inject({
      method: "GET", url: "/api/v1/platform/audit-events?search=student&limit=20&offset=20", headers,
    });
    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 200);
    assert.equal(first.headers["cache-control"], "no-store");
    assert.equal(second.headers["cache-control"], "no-store");
    assert.equal(first.json().data[0].id, "event-at-0");
    assert.equal(second.json().data[0].id, "event-at-20");
    assert.deepEqual(calls, [
      { actorAuthUserId: "0f010e28-cfeb-4bef-845c-fc548dc07167", search: "student", limit: 20, offset: 0 },
      { actorAuthUserId: "0f010e28-cfeb-4bef-845c-fc548dc07167", search: "student", limit: 20, offset: 20 },
    ]);
  } finally {
    await app.close();
  }
});

test("Founder oversight fails closed when the database reader is unavailable", async () => {
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({
      userId: "founder-app-user", authUserId: "0f010e28-cfeb-4bef-845c-fc548dc07167", userStatus: "active",
    }),
    readPlatformControlCentreOverview: async () => { throw new Error("sensitive database diagnostic"); },
  });
  try {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/platform/control-centre/overview",
      headers: { authorization: "Bearer valid.access.token.value" },
    });
    assert.equal(response.statusCode, 503);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.json().error, "Service Unavailable");
    assert.equal(JSON.stringify(response.json()).includes("sensitive database diagnostic"), false);
  } finally {
    await app.close();
  }
});


test("school notice SMS dispatch requires notices:write permission", async () => {
  let called = false;
  const schoolId = "11111111-1111-4111-8111-111111111111";
  const noticeId = "22222222-2222-4222-8222-222222222222";
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({
      userId: "33333333-3333-4333-8333-333333333333",
      authUserId: "44444444-4444-4444-8444-444444444444",
      userStatus: "active",
      accessToken: "a".repeat(40),
    }),
    resolveTenantContext: async () => ({
      userId: "33333333-3333-4333-8333-333333333333",
      schoolId,
      membershipId: "55555555-5555-4555-8555-555555555555",
      role: "teacher",
      permissions: ["notices:read"],
    }),
    dispatchSchoolNoticeSms: async () => { called = true; return { queued: 1, failed: 0, batches: 1 }; },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${schoolId}/notices/${noticeId}/dispatch-sms`,
    });
    assert.equal(response.statusCode, 403);
    assert.equal(called, false);
  } finally {
    await app.close();
  }
});

test("school notice SMS dispatch is disabled while messaging is coming soon", async () => {
  const schoolId = "11111111-1111-4111-8111-111111111111";
  const noticeId = "22222222-2222-4222-8222-222222222222";
  let called = false;
  const app = buildApp(config, false, {
    authenticateRequest: async () => ({
      userId: "33333333-3333-4333-8333-333333333333",
      authUserId: "44444444-4444-4444-8444-444444444444",
      userStatus: "active",
      accessToken: "a".repeat(40),
    }),
    resolveTenantContext: async () => ({
      userId: "33333333-3333-4333-8333-333333333333",
      schoolId,
      membershipId: "55555555-5555-4555-8555-555555555555",
      role: "school_admin",
      permissions: ["notices:read", "notices:write"],
    }),
    dispatchSchoolNoticeSms: async () => { called = true; return { queued: 12, failed: 1, batches: 1 }; },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${schoolId}/notices/${noticeId}/dispatch-sms`,
    });
    assert.equal(response.statusCode, 503);
    assert.match(response.json().message, /coming soon/i);
    assert.equal(called, false);
  } finally {
    await app.close();
  }
});


test("TumaSend webhook rejects requests without a valid raw-body signature", async () => {
  const app = buildApp({ ...config, tumasendWebhookSecret: "s".repeat(32) }, false, {
    recordTumaSendDeliveryEvent: async () => 1,
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/tumasend",
      headers: { "content-type": "application/json", "x-tumasend-signature": "sha256=invalid" },
      payload: JSON.stringify({ event_type: "message.delivered", payload: { channel: "sms" } }),
    });
    assert.equal(response.statusCode, 401);
  } finally {
    await app.close();
  }
});

test("TumaSend webhook verifies the signature and records SMS delivery events", async () => {
  const secret = "s".repeat(32);
  const raw = JSON.stringify({
    event_type: "message.delivered",
    payload: { batch_id: "batch-example-123", recipient: "+265991234567", channel: "sms", status: "delivered" },
  });
  const signature = `sha256=${createHmac("sha256", secret).update(Buffer.from(raw)).digest("hex")}`;
  let recorded: unknown = null;
  const app = buildApp({ ...config, tumasendWebhookSecret: secret }, false, {
    recordTumaSendDeliveryEvent: async (input) => { recorded = input; return 1; },
  });
  try {
    const prefixedResponse = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/tumasend",
      headers: { "content-type": "application/json", "x-tumasend-signature": signature },
      payload: raw,
    });
    assert.equal(prefixedResponse.statusCode, 200);
    assert.deepEqual(prefixedResponse.json(), { received: true, updated: 1 });

    const rawHexResponse = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/tumasend",
      headers: {
        "content-type": "application/json",
        "x-tumasend-signature": signature.replace(/^sha256=/, ""),
      },
      payload: raw,
    });
    assert.equal(rawHexResponse.statusCode, 200);
    assert.deepEqual(rawHexResponse.json(), { received: true, updated: 1 });
    assert.deepEqual(recorded, {
      batchId: "batch-example-123", recipient: "+265991234567", status: "delivered",
    });
  } finally {
    await app.close();
  }
});


test("TumaSend webhook acknowledges signed test and unsupported events without an SMS payload", async () => {
  const secret = "s".repeat(32);
  const raw = JSON.stringify({ event_type: "webhook.test", created_at: "2026-12-23T18:40:00Z" });
  const signature = `sha256=${createHmac("sha256", secret).update(Buffer.from(raw)).digest("hex")}`;
  let recorded = false;
  const app = buildApp({ ...config, tumasendWebhookSecret: secret }, false, {
    recordTumaSendDeliveryEvent: async () => { recorded = true; return 1; },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/tumasend",
      headers: { "content-type": "application/json", "x-tumasend-signature": signature },
      payload: raw,
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { received: true, ignored: true });
    assert.equal(recorded, false);
  } finally {
    await app.close();
  }
});

test("TumaSend webhook rejects delivery events with missing fields and does not call persistence", async () => {
  const secret = "s".repeat(32);
  const raw = JSON.stringify({
    event_type: "message.delivered",
    payload: { batch_id: "batch-example-123", channel: "sms" },
  });
  const signature = `sha256=${createHmac("sha256", secret).update(Buffer.from(raw)).digest("hex")}`;
  let recorded = false;
  const app = buildApp({ ...config, tumasendWebhookSecret: secret }, false, {
    recordTumaSendDeliveryEvent: async () => { recorded = true; return 1; },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/tumasend",
      headers: { "content-type": "application/json", "x-tumasend-signature": signature },
      payload: raw,
    });
    assert.equal(response.statusCode, 400);
    assert.equal(recorded, false);
  } finally {
    await app.close();
  }
});


test("TumaSend webhook accepts the account event alias and top-level per-recipient delivery fields", async () => {
  const secret = "s".repeat(32);
  const raw = JSON.stringify({
    event: "message.delivered",
    batch_id: "batch-account-format",
    recipient: "+265991234567",
    channel: "sms",
    status: "delivered",
  });
  const signature = `sha256=${createHmac("sha256", secret).update(Buffer.from(raw)).digest("hex")}`;
  let recorded: unknown = null;
  const app = buildApp({ ...config, tumasendWebhookSecret: secret }, false, {
    recordTumaSendDeliveryEvent: async (input) => { recorded = input; return 1; },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/tumasend",
      headers: { "content-type": "application/json", "x-tumasend-signature": signature },
      payload: raw,
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { received: true, updated: 1 });
    assert.deepEqual(recorded, {
      batchId: "batch-account-format", recipient: "+265991234567", status: "delivered",
    });
  } finally {
    await app.close();
  }
});

test("TumaSend webhook accepts nested account delivery data using event alias", async () => {
  const secret = "s".repeat(32);
  const raw = JSON.stringify({
    event: "message.failed",
    data: { batch_id: "batch-nested-format", recipient: "+265991234567", channel: "sms", status: "failed" },
  });
  const signature = `sha256=${createHmac("sha256", secret).update(Buffer.from(raw)).digest("hex")}`;
  let recorded: unknown = null;
  const app = buildApp({ ...config, tumasendWebhookSecret: secret }, false, {
    recordTumaSendDeliveryEvent: async (input) => { recorded = input; return 1; },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/tumasend",
      headers: { "content-type": "application/json", "x-tumasend-signature": signature },
      payload: raw,
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { received: true, updated: 1 });
    assert.deepEqual(recorded, {
      batchId: "batch-nested-format", recipient: "+265991234567", status: "failed",
    });
  } finally {
    await app.close();
  }
});

test("TumaSend batch summary is acknowledged without inventing individual recipient outcomes", async () => {
  const secret = "s".repeat(32);
  const raw = JSON.stringify({
    event: "batch.completed",
    batch_id: "batch-summary-only",
    channel: "sms",
    status: "completed",
    total_delivered: 1,
    total_failed: 0,
    total_recipients: 1,
    total_sent: 1,
  });
  const signature = `sha256=${createHmac("sha256", secret).update(Buffer.from(raw)).digest("hex")}`;
  let recorded = false;
  const app = buildApp({ ...config, tumasendWebhookSecret: secret }, false, {
    recordTumaSendDeliveryEvent: async () => { recorded = true; return 1; },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/tumasend",
      headers: { "content-type": "application/json", "x-tumasend-signature": signature },
      payload: raw,
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { received: true, ignored: true });
    assert.equal(recorded, false);
  } finally {
    await app.close();
  }
});


test("expired subscriptions retain read-only access to entitled school records", async () => {
  let reads = 0;
  const app = buildApp(config, false, financeDependencies(["students:read"], {
    enforceSchoolEntitlements: true,
    checkSchoolEntitlement: async () => ({
      allowed: true, enforcementEnabled: true, accessMode: "read_only",
      reason: "subscription_expired_read_only",
    }),
    readSchoolRecords: async () => { reads += 1; return [{ id: "student-1" }]; },
  }));
  try {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/schools/${financeSchoolId}/records/students`,
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["x-edumanager-access-mode"], "read_only");
    assert.deepEqual(response.json().data, [{ id: "student-1" }]);
    assert.equal(reads, 1);
  } finally {
    await app.close();
  }
});

test("expired subscriptions cannot write finance records while in read-only mode", async () => {
  let writes = 0;
  const app = buildApp(config, false, financeDependencies(["finance:read", "finance:write"], {
    enforceSchoolEntitlements: true,
    checkSchoolEntitlement: async () => ({
      allowed: true, enforcementEnabled: true, accessMode: "read_only",
      reason: "subscription_expired_read_only",
    }),
    recordFinancePayment: async () => { writes += 1; return { id: financeInvoiceId }; },
  }));
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${financeSchoolId}/finance/payments`,
      payload: {
        invoiceId: financeInvoiceId, amount: 1000, paymentMethod: "cash",
      },
    });
    assert.equal(response.statusCode, 403);
    assert.equal(response.json().code, "SUBSCRIPTION_READ_ONLY");
    assert.equal(writes, 0);
  } finally {
    await app.close();
  }
});


test("the seven-day subscription grace period keeps school write operations available", async () => {
  let writes = 0;
  let checkedKey = "";
  const noticeId = "b8000000-0000-4000-8000-000000000008";
  const app = buildApp(config, false, financeDependencies(["notices:write"], {
    enforceSchoolEntitlements: true,
    checkSchoolEntitlement: async (input) => {
      checkedKey = input.entitlementKey;
      return { allowed: true, accessMode: "grace", reason: "subscription_grace_period" };
    },
    dispatchSchoolNoticeSms: async () => { writes += 1; return { queued: 1, failed: 0, batches: 1 }; },
  }));
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${financeSchoolId}/notices/${noticeId}/dispatch-sms`,
    });
    assert.equal(response.statusCode, 503);
    assert.match(response.json().message, /coming soon/i);
    assert.equal(response.headers["x-edumanager-access-mode"], "grace");
    assert.equal(checkedKey, "school_access");
    assert.equal(writes, 0);
  } finally {
    await app.close();
  }
});

test("read-only subscription mode blocks school writes outside feature-specific routes", async () => {
  let writes = 0;
  let checkedKey = "";
  const noticeId = "b8000000-0000-4000-8000-000000000008";
  const app = buildApp(config, false, financeDependencies(["notices:write"], {
    enforceSchoolEntitlements: true,
    checkSchoolEntitlement: async (input) => {
      checkedKey = input.entitlementKey;
      return { allowed: true, accessMode: "read_only", reason: "subscription_expired_read_only" };
    },
    dispatchSchoolNoticeSms: async () => { writes += 1; return { queued: 1, failed: 0, batches: 1 }; },
  }));
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${financeSchoolId}/notices/${noticeId}/dispatch-sms`,
    });
    assert.equal(response.statusCode, 403);
    assert.equal(response.json().code, "SUBSCRIPTION_READ_ONLY");
    assert.equal(checkedKey, "school_access");
    assert.equal(writes, 0);
  } finally {
    await app.close();
  }
});


test("PayChangu Connect and online fee checkout use the shared Basic-and-Premium entitlement", async () => {
  const checks: string[] = [];
  const app = buildApp(config, false, financeDependencies(["finance:write"], {
    enforceSchoolEntitlements: true,
    checkSchoolEntitlement: async (input) => {
      checks.push(input.entitlementKey);
      return { allowed: input.entitlementKey === "school_access" };
    },
    beginSchoolPayChanguConnect: async () => { throw new Error("must not start without entitlement"); },
    createSchoolFeePayChanguCheckoutIntent: async () => { throw new Error("must not create checkout without entitlement"); },
  }));
  try {
    const connect = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${financeSchoolId}/finance/paychangu/connect`,
    });
    assert.equal(connect.statusCode, 403);
    assert.equal(connect.json().code, "SUBSCRIPTION_ENTITLEMENT_REQUIRED");

    const checkout = await app.inject({
      method: "POST",
      url: `/api/v1/schools/${financeSchoolId}/finance/paychangu/fee-checkout`,
    });
    assert.equal(checkout.statusCode, 403);
    assert.equal(checkout.json().code, "SUBSCRIPTION_ENTITLEMENT_REQUIRED");
    assert.deepEqual(checks, [
      "school_access", "online_fee_collection",
      "school_access", "online_fee_collection",
    ]);
  } finally {
    await app.close();
  }
});
