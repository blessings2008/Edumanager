import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { createSupabasePlatformAdministratorResolver, createSupabasePlatformAdministratorGrant, createSupabasePlatformAdministratorRevoker } from "../src/persistence/supabase-adapters.js";

const apiConfig = {
  port: 4000,
  host: "127.0.0.1",
  webOrigins: ["http://localhost:5173"],
  trustedProxies: [],
};

test("platform access is separate from school roles and requires an explicit global assignment", async () => {
  const schoolUser = buildApp(apiConfig, false, {
    authenticateRequest: async () => ({ userId: "a0000000-0000-4000-8000-000000000001", userStatus: "active" }),
    isPlatformAdministrator: async () => false,
  });
  try {
    const response = await schoolUser.inject({ method: "GET", url: "/api/v1/platform/access" });
    assert.equal(response.statusCode, 403);
  } finally { await schoolUser.close(); }

  const platformAdmin = buildApp(apiConfig, false, {
    authenticateRequest: async () => ({ userId: "a0000000-0000-4000-8000-000000000001", userStatus: "active" }),
    isPlatformAdministrator: async () => true,
  });
  try {
    const response = await platformAdmin.inject({ method: "GET", url: "/api/v1/platform/access" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { data: { isPlatformAdministrator: true } });
  } finally { await platformAdmin.close(); }
});

test("platform access fails closed when global administrator lookup is unavailable", async () => {
  const app = buildApp(apiConfig, false, {
    authenticateRequest: async () => ({ userId: "a0000000-0000-4000-8000-000000000001", userStatus: "active" }),
  });
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/platform/access" });
    assert.equal(response.statusCode, 503);
  } finally { await app.close(); }
});

test("platform administrator resolver uses the server-only secret key", async () => {
  const capturedHeaders: Headers[] = [];
  const resolver = createSupabasePlatformAdministratorResolver({
    url: "https://project.supabase.co",
    publishableKey: "sb_publishable_test_key",
    secretKey: "sb_secret_server_only_test_key",
    fetcher: async (_input, init) => {
      capturedHeaders.push(new Headers(init?.headers));
      return new Response(JSON.stringify([
        { user_id: "a0000000-0000-4000-8000-000000000001", status: "active" },
      ]), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });
  assert.equal(await resolver("a0000000-0000-4000-8000-000000000001"), true);
  assert.equal(capturedHeaders[0]?.get("apikey"), "sb_secret_server_only_test_key");
  assert.equal(capturedHeaders[0]?.get("authorization"), "Bearer sb_secret_server_only_test_key");
});

test("platform administrator resolver refuses to run without a server secret", async () => {
  const resolver = createSupabasePlatformAdministratorResolver({
    url: "https://project.supabase.co",
    publishableKey: "sb_publishable_test_key",
  });
  await assert.rejects(() => resolver("a0000000-0000-4000-8000-000000000001"));
});

test("only a platform administrator can grant or revoke another global administrator", async () => {
  const actorUserId = "a0000000-0000-4000-8000-000000000001";
  const targetUserId = "b0000000-0000-4000-8000-000000000002";
  const calls: Array<{ kind: string; input: unknown }> = [];
  const app = buildApp(apiConfig, false, {
    authenticateRequest: async () => ({ userId: actorUserId, userStatus: "active" }),
    isPlatformAdministrator: async () => true,
    grantPlatformAdministrator: async input => { calls.push({ kind: "grant", input }); return true; },
    revokePlatformAdministrator: async input => { calls.push({ kind: "revoke", input }); return true; },
  });
  try {
    const grant = await app.inject({ method: "POST", url: "/api/v1/platform/administrators/grant", payload: { userId: targetUserId, reason: "Approved platform support role" } });
    assert.equal(grant.statusCode, 200);
    const revoke = await app.inject({ method: "POST", url: "/api/v1/platform/administrators/revoke", payload: { userId: targetUserId, reason: "Role no longer required" } });
    assert.equal(revoke.statusCode, 200);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], { kind: "grant", input: { userId: targetUserId, actorUserId, reason: "Approved platform support role" } });
    assert.deepEqual(calls[1], { kind: "revoke", input: { userId: targetUserId, actorUserId, reason: "Role no longer required" } });
  } finally { await app.close(); }
});

test("platform administrator management validates inputs and prevents self-revocation", async () => {
  let writes = 0;
  const actorUserId = "a0000000-0000-4000-8000-000000000001";
  const app = buildApp(apiConfig, false, {
    authenticateRequest: async () => ({ userId: actorUserId, userStatus: "active" }),
    isPlatformAdministrator: async () => true,
    grantPlatformAdministrator: async () => { writes += 1; return true; },
    revokePlatformAdministrator: async () => { writes += 1; return true; },
  });
  try {
    const invalid = await app.inject({ method: "POST", url: "/api/v1/platform/administrators/grant", payload: { userId: "not-a-uuid", reason: "x" } });
    assert.equal(invalid.statusCode, 400);
    const selfRevoke = await app.inject({ method: "POST", url: "/api/v1/platform/administrators/revoke", payload: { userId: actorUserId, reason: "Self revoke" } });
    assert.equal(selfRevoke.statusCode, 409);
    assert.equal(writes, 0);
  } finally { await app.close(); }
});

test("platform administrator grant and revoke adapters use the server-only key and audited database fields", async () => {
  const calls: Array<{ method: string; url: string; headers: Headers; body: Record<string, unknown> }> = [];
  const config = {
    url: "https://project.supabase.co",
    publishableKey: "sb_publishable_test_key",
    secretKey: "sb_secret_server_only_test_key",
    fetcher: async (input: string | URL, init?: RequestInit) => {
      calls.push({
        method: init?.method ?? "GET",
        url: String(input),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      });
      return new Response(JSON.stringify([{ user_id: "b0000000-0000-4000-8000-000000000002" }]), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    },
  };
  const grant = createSupabasePlatformAdministratorGrant(config);
  const revoke = createSupabasePlatformAdministratorRevoker(config);
  const actorUserId = "a0000000-0000-4000-8000-000000000001";
  const userId = "b0000000-0000-4000-8000-000000000002";
  assert.equal(await grant({ userId, actorUserId, reason: "Approved global role" }), true);
  assert.equal(await revoke({ userId, actorUserId, reason: "Role no longer needed" }), true);
  assert.equal(calls[0].method, "POST");
  assert.match(calls[0].headers.get("Prefer") ?? "", /resolution=merge-duplicates/);
  assert.equal(calls[0].headers.get("apikey"), config.secretKey);
  assert.equal(calls[0].body.granted_by, actorUserId);
  assert.equal(calls[1].method, "PATCH");
  assert.equal(calls[1].headers.get("apikey"), config.secretKey);
  assert.equal(calls[1].body.revoked_by, actorUserId);
  assert.equal(calls[1].body.status, "revoked");
});
