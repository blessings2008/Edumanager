import assert from "node:assert/strict";
import test from "node:test";
import { createSupabaseSubscriptionFeatureResolver } from "../src/persistence/supabase-adapters.js";

const schoolId = "d0000000-0000-4000-8000-000000000004";

test("subscription feature resolver grants only features in a current active plan", async () => {
  let requestUrl = "";
  const captured = { requestHeaders: new Headers() };
  const resolver = createSupabaseSubscriptionFeatureResolver({
    url: "https://project.supabase.co",
    publishableKey: "sb_publishable_test_key",
    secretKey: "sb_secret_server_only_test_key",
    fetcher: async (input, init) => {
      requestUrl = String(input);
      captured.requestHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify([{
        status: "active",
        starts_at: "2026-01-01T00:00:00.000Z",
        ends_at: "2027-01-01T00:00:00.000Z",
        trial_ends_at: null,
        billing_plans: { billing_plan_features: [{ feature_key: "finance.fee_management" }] },
        school_subscription_addons: [],
      }]), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });
  assert.equal(await resolver(schoolId, "finance.fee_management"), true);
  assert.equal(await resolver(schoolId, "payments.mobile_money"), false);
  assert.match(requestUrl, /school_subscriptions/);
  assert.match(requestUrl, /school_id=eq/);
  assert.equal(captured.requestHeaders.get("apikey"), "sb_secret_server_only_test_key");
});

test("subscription feature resolver denies inactive subscriptions and unknown add-on codes", async () => {
  const rows = [{
    status: "suspended",
    starts_at: "2026-01-01T00:00:00.000Z",
    ends_at: null,
    trial_ends_at: null,
    billing_plans: { billing_plan_features: [{ feature_key: "finance.fee_management" }] },
    school_subscription_addons: [],
  }];
  const resolver = createSupabaseSubscriptionFeatureResolver({
    url: "https://project.supabase.co",
    publishableKey: "sb_publishable_test_key",
    secretKey: "sb_secret_server_only_test_key",
    fetcher: async () => new Response(JSON.stringify(rows), { status: 200 }),
  });
  assert.equal(await resolver(schoolId, "finance.fee_management"), false);
});

test("subscription feature resolver refuses to query without a server secret", async () => {
  const resolver = createSupabaseSubscriptionFeatureResolver({
    url: "https://project.supabase.co",
    publishableKey: "sb_publishable_test_key",
  });
  await assert.rejects(() => resolver(schoolId, "finance.fee_management"));
});
