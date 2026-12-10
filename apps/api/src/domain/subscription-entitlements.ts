export type AddonCode = "parent_portal" | "mobile_money_collection" | "additional_campus" | "staff_training" | "sms_bundle";

export const ADDON_FEATURE_KEYS: Readonly<Record<AddonCode, readonly string[]>> = {
  parent_portal: ["parent.portal"],
  mobile_money_collection: ["payments.mobile_money"],
  additional_campus: ["campuses.multiple"],
  staff_training: [],
  sms_bundle: ["communications.sms"],
};

export type SubscriptionLifecycleStatus =
  | "pending" | "trialing" | "active" | "past_due" | "suspended" | "cancelled" | "expired";

export interface SubscriptionAddonSnapshot {
  code: AddonCode;
  status: "pending" | "active" | "cancelled" | "expired";
  startsAt?: string | null;
  endsAt?: string | null;
}

export interface SubscriptionEntitlementSnapshot {
  status: SubscriptionLifecycleStatus;
  startsAt?: string | null;
  endsAt?: string | null;
  trialEndsAt?: string | null;
  planFeatures: readonly string[];
  addons: readonly SubscriptionAddonSnapshot[];
}

export type EntitlementDecision =
  | { active: false; reason: "no_subscription" | "inactive_status" | "not_started" | "expired" | "trial_expired"; featureKeys: [] }
  | { active: true; reason: "active_subscription" | "active_trial"; featureKeys: string[] };

function timestamp(value: string | null | undefined): number | null | "invalid" {
  if (value == null) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : "invalid";
}

function withinWindow(startsAt: string | null | undefined, endsAt: string | null | undefined, now: number): boolean {
  const start = timestamp(startsAt);
  const end = timestamp(endsAt);
  if (start === "invalid" || end === "invalid") return false;
  if (start !== null && start > now) return false;
  if (end !== null && end <= now) return false;
  return true;
}

/**
 * Resolves product feature entitlements only. Staff permissions and school
 * membership must still be checked independently by the API/database.
 */
export function resolveSubscriptionEntitlements(
  subscription: SubscriptionEntitlementSnapshot | null,
  nowIso: string,
): EntitlementDecision {
  if (!subscription) return { active: false, reason: "no_subscription", featureKeys: [] };

  const now = Date.parse(nowIso);
  if (!Number.isFinite(now)) throw new RangeError("A valid current timestamp is required.");

  if (subscription.status !== "active" && subscription.status !== "trialing") {
    return { active: false, reason: "inactive_status", featureKeys: [] };
  }
  if (!withinWindow(subscription.startsAt, subscription.endsAt, now)) {
    const end = timestamp(subscription.endsAt);
    return {
      active: false,
      reason: end !== null && end !== "invalid" && end <= now ? "expired" : "not_started",
      featureKeys: [],
    };
  }

  if (subscription.status === "trialing") {
    const trialEnd = timestamp(subscription.trialEndsAt);
    if (trialEnd === null || trialEnd === "invalid" || trialEnd <= now) {
      return { active: false, reason: "trial_expired", featureKeys: [] };
    }
  }

  const features = new Set(subscription.planFeatures);
  for (const addon of subscription.addons) {
    if (addon.status !== "active" || !withinWindow(addon.startsAt, addon.endsAt, now)) continue;
    for (const feature of ADDON_FEATURE_KEYS[addon.code]) features.add(feature);
  }

  return {
    active: true,
    reason: subscription.status === "trialing" ? "active_trial" : "active_subscription",
    featureKeys: [...features].sort(),
  };
}
