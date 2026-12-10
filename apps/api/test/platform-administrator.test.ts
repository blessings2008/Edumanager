import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { createSupabasePlatformAdministratorResolver } from "../src/persistence/supabase-adapters.js";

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
