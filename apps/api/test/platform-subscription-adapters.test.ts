import assert from "node:assert/strict";
import test from "node:test";
import {
  createPlatformSubscriptionPlanCreator,
  createPlatformSubscriptionPlanVersionActivator,
  createPlatformSchoolSubscriptionAssigner,
  createSchoolPlatformSubscriptionReader,
} from "../src/persistence/supabase-adapters.js";

const baseConfig = {
  url: "https://example-project.supabase.co",
  publishableKey: "sb_publishable_test_key",
  secretKey: "sb_secret_test_key",
};

test("Founder plan commands use the server secret key and never forward a browser token", async () => {
  let receivedUrl = "";
  let receivedInit: RequestInit | undefined;
  const creator = createPlatformSubscriptionPlanCreator({
    ...baseConfig,
    fetcher: async (input, init) => {
      receivedUrl = String(input);
      receivedInit = init;
      return new Response(JSON.stringify({ id: "plan-1", status: "draft" }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    },
  });
  const result = await creator({
    actorAuthUserId: "20000000-0000-4000-8000-000000000001",
    requestId: "30000000-0000-4000-8000-000000000001",
    code: "starter",
    displayName: "Starter",
  });
  assert.equal(receivedUrl, "https://example-project.supabase.co/rest/v1/rpc/platform_admin_create_subscription_plan");
  assert.equal(receivedInit?.method, "POST");
  const headers = new Headers(receivedInit?.headers);
  assert.equal(headers.get("apikey"), "sb_secret_test_key");
  assert.equal(headers.get("authorization"), null);
  assert.deepEqual(JSON.parse(String(receivedInit?.body)), {
    p_actor_auth_user_id: "20000000-0000-4000-8000-000000000001",
    p_request_id: "30000000-0000-4000-8000-000000000001",
    p_code: "starter",
    p_display_name: "Starter",
    p_description: null,
  });
  assert.deepEqual(result, { id: "plan-1", status: "draft" });
});

test("plan activation adapter passes explicit Founder identity and effective date", async () => {
  let payload: Record<string, unknown> = {};
  const activator = createPlatformSubscriptionPlanVersionActivator({
    ...baseConfig,
    fetcher: async (_input, init) => {
      payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ status: "active" }), { status: 200 });
    },
  });
  const result = await activator({
    actorAuthUserId: "20000000-0000-4000-8000-000000000001",
    requestId: "30000000-0000-4000-8000-000000000002",
    planVersionId: "40000000-0000-4000-8000-000000000001",
    effectiveFrom: "2027-01-01T00:00:00.000Z",
  });
  assert.deepEqual(payload, {
    p_actor_auth_user_id: "20000000-0000-4000-8000-000000000001",
    p_request_id: "30000000-0000-4000-8000-000000000002",
    p_plan_version_id: "40000000-0000-4000-8000-000000000001",
    p_effective_from: "2027-01-01T00:00:00.000Z",
  });
  assert.deepEqual(result, { status: "active" });
});

test("school subscription adapter forwards the verified user access token and requested school", async () => {
  let receivedUrl = "";
  let receivedInit: RequestInit | undefined;
  const reader = createSchoolPlatformSubscriptionReader({
    ...baseConfig,
    fetcher: async (input, init) => {
      receivedUrl = String(input);
      receivedInit = init;
      return new Response(JSON.stringify({ subscription: null, invoices: [] }), { status: 200 });
    },
  });
  const result = await reader({
    schoolId: "40000000-0000-4000-8000-000000000001",
    accessToken: "verified.user.access.token",
  });
  assert.equal(receivedUrl, "https://example-project.supabase.co/rest/v1/rpc/get_my_school_platform_subscription");
  const headers = new Headers(receivedInit?.headers);
  assert.equal(headers.get("apikey"), "sb_publishable_test_key");
  assert.equal(headers.get("authorization"), "Bearer verified.user.access.token");
  assert.deepEqual(JSON.parse(String(receivedInit?.body)), {
    p_school_id: "40000000-0000-4000-8000-000000000001",
  });
  assert.deepEqual(result, { subscription: null, invoices: [] });
});


test("subscription assignment adapter uses the server secret and forwards explicit billing dates", async () => {
  let receivedUrl = "";
  let receivedInit: RequestInit | undefined;
  const assigner = createPlatformSchoolSubscriptionAssigner({
    ...baseConfig,
    fetcher: async (input, init) => {
      receivedUrl = String(input);
      receivedInit = init;
      return new Response(JSON.stringify({ subscriptionId: "50000000-0000-4000-8000-000000000001" }), { status: 200 });
    },
  });
  const result = await assigner({
    actorAuthUserId: "20000000-0000-4000-8000-000000000001",
    requestId: "30000000-0000-4000-8000-000000000003",
    schoolId: "40000000-0000-4000-8000-000000000001",
    planVersionId: "40000000-0000-4000-8000-000000000002",
    startsAt: "2027-01-01T00:00:00.000Z",
    periodStart: "2027-01-01T00:00:00.000Z",
    periodEnd: "2027-04-01T00:00:00.000Z",
    reason: "Approved school subscription",
  });
  assert.equal(receivedUrl, "https://example-project.supabase.co/rest/v1/rpc/platform_admin_assign_school_subscription");
  assert.equal(receivedInit?.method, "POST");
  const headers = new Headers(receivedInit?.headers);
  assert.equal(headers.get("apikey"), "sb_secret_test_key");
  assert.equal(headers.get("authorization"), null);
  assert.deepEqual(JSON.parse(String(receivedInit?.body)), {
    p_actor_auth_user_id: "20000000-0000-4000-8000-000000000001",
    p_request_id: "30000000-0000-4000-8000-000000000003",
    p_school_id: "40000000-0000-4000-8000-000000000001",
    p_plan_version_id: "40000000-0000-4000-8000-000000000002",
    p_starts_at: "2027-01-01T00:00:00.000Z",
    p_period_start: "2027-01-01T00:00:00.000Z",
    p_period_end: "2027-04-01T00:00:00.000Z",
    p_reason: "Approved school subscription",
  });
  assert.deepEqual(result, { subscriptionId: "50000000-0000-4000-8000-000000000001" });
});
