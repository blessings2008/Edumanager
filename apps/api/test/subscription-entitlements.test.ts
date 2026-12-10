import assert from "node:assert/strict";
import test from "node:test";
import { ADDON_FEATURES } from "../../../packages/contracts/src/pricing.js";
import { ADDON_FEATURE_KEYS, resolveSubscriptionEntitlements, type SubscriptionEntitlementSnapshot } from "../src/domain/subscription-entitlements.js";

const now = "2026-12-10T12:00:00.000Z";
const active: SubscriptionEntitlementSnapshot = {
  status: "active",
  startsAt: "2026-12-01T00:00:00.000Z",
  endsAt: "2027-03-01T00:00:00.000Z",
  planFeatures: ["students.records", "attendance.registers"],
  addons: [],
};

test("API add-on entitlements stay aligned with the shared pricing catalogue", () => {
  assert.deepEqual(ADDON_FEATURE_KEYS, ADDON_FEATURES);
});

test("no subscription and non-active lifecycle states fail closed", () => {
  assert.deepEqual(resolveSubscriptionEntitlements(null, now), {
    active: false, reason: "no_subscription", featureKeys: [],
  });
  for (const status of ["pending", "past_due", "suspended", "cancelled", "expired"] as const) {
    assert.equal(resolveSubscriptionEntitlements({ ...active, status }, now).active, false);
  }
});

test("active subscriptions receive only their plan features", () => {
  assert.deepEqual(resolveSubscriptionEntitlements(active, now), {
    active: true,
    reason: "active_subscription",
    featureKeys: ["attendance.registers", "students.records"],
  });
});

test("trial subscriptions require an unexpired trial end", () => {
  assert.equal(resolveSubscriptionEntitlements({
    ...active, status: "trialing", trialEndsAt: "2026-12-11T00:00:00.000Z",
  }, now).reason, "active_trial");
  assert.equal(resolveSubscriptionEntitlements({
    ...active, status: "trialing", trialEndsAt: "2026-12-10T12:00:00.000Z",
  }, now).reason, "trial_expired");
  assert.equal(resolveSubscriptionEntitlements({
    ...active, status: "trialing", trialEndsAt: null,
  }, now).reason, "trial_expired");
});

test("subscription start and end timestamps are enforced", () => {
  assert.equal(resolveSubscriptionEntitlements({
    ...active, startsAt: "2026-12-11T00:00:00.000Z",
  }, now).reason, "not_started");
  assert.equal(resolveSubscriptionEntitlements({
    ...active, endsAt: "2026-12-10T12:00:00.000Z",
  }, now).reason, "expired");
  assert.equal(resolveSubscriptionEntitlements({
    ...active, endsAt: "not-a-date",
  }, now).active, false);
});

test("active add-ons grant only their mapped feature keys", () => {
  const result = resolveSubscriptionEntitlements({
    ...active,
    addons: [
      { code: "parent_portal", status: "active" },
      { code: "mobile_money_collection", status: "pending" },
      { code: "sms_bundle", status: "active" },
      { code: "additional_campus", status: "active", endsAt: "2026-12-10T11:59:59.000Z" },
      { code: "staff_training", status: "active" },
    ],
  }, now);
  assert.deepEqual(result.featureKeys, [
    "attendance.registers", "communications.sms", "parent.portal", "students.records",
  ]);
});

test("invalid now timestamp is rejected", () => {
  assert.throws(() => resolveSubscriptionEntitlements(active, "invalid"), RangeError);
});
