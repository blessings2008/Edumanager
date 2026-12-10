import test from "node:test";
import assert from "node:assert/strict";
import {
  applyAnnualPrepaymentDiscount,
  getStudentBand,
  isAddonAvailable,
  isAddonIncluded,
  isFeatureIncluded,
  quoteSmsBundle,
  quoteSubscription,
} from "../../../packages/contracts/src/pricing.js";

test("student counts map to the correct pricing bands", () => {
  assert.equal(getStudentBand(1).code, "up_to_200");
  assert.equal(getStudentBand(200).code, "up_to_200");
  assert.equal(getStudentBand(201).code, "201_to_500");
  assert.equal(getStudentBand(500).code, "201_to_500");
  assert.equal(getStudentBand(501).code, "501_to_1000");
  assert.equal(getStudentBand(1000).code, "501_to_1000");
  assert.equal(getStudentBand(1001).code, "over_1000");
  assert.throws(() => getStudentBand(0), RangeError);
  assert.throws(() => getStudentBand(1.5), RangeError);
});

test("launch term prices match the approved pricing grid", () => {
  assert.deepEqual(quoteSubscription("basic", 200), {
    kind: "fixed", tier: "basic", studentBand: "up_to_200", amountMwk: 150_000, billingPeriod: "term",
  });
  assert.equal(quoteSubscription("standard", 350).kind, "fixed");
  assert.equal(quoteSubscription("premium", 700).kind, "fixed");
  assert.deepEqual(quoteSubscription("premium", 1001), {
    kind: "custom_quote", tier: "premium", studentBand: "over_1000", billingPeriod: "term",
  });
});

test("tier entitlements are distinct from user permissions", () => {
  assert.equal(isFeatureIncluded("basic", "attendance.registers"), true);
  assert.equal(isFeatureIncluded("basic", "parent.portal"), false);
  assert.equal(isFeatureIncluded("standard", "parent.portal"), true);
  assert.equal(isFeatureIncluded("premium", "campuses.multiple"), true);
});

test("included features cannot be purchased again as add-ons", () => {
  assert.equal(isAddonIncluded("standard", "parent_portal"), true);
  assert.equal(isAddonAvailable("standard", "parent_portal"), false);
  assert.equal(isAddonAvailable("basic", "parent_portal"), true);
  assert.equal(isAddonIncluded("premium", "mobile_money_collection"), true);
  assert.equal(isAddonAvailable("standard", "mobile_money_collection"), true);
  assert.equal(isAddonAvailable("premium", "additional_campus"), false);
});

test("SMS bundle quote applies a 20 percent markup to verified provider cost", () => {
  assert.equal(quoteSmsBundle(10_000), 12_000);
  assert.equal(quoteSmsBundle(0), 0);
  assert.throws(() => quoteSmsBundle(-1), RangeError);
});

test("annual prepayment discount is 10 percent across three terms", () => {
  assert.equal(applyAnnualPrepaymentDiscount(220_000), 594_000);
  assert.throws(() => applyAnnualPrepaymentDiscount(-1), RangeError);
});
