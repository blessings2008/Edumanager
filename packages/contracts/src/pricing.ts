/**
 * Founder-approved launch pricing and feature catalogue.
 *
 * Prices are MWK. Subscription prices are per academic term.
 * This is the commercial source of truth; it does not activate subscriptions,
 * collect payments, or enforce feature access by itself.
 */
export type SubscriptionTier = "basic" | "standard" | "premium";
export type StudentBandCode = "up_to_200" | "201_to_500" | "501_to_1000" | "over_1000";

export type StudentBand = {
  code: StudentBandCode;
  label: string;
  minStudents: number;
  maxStudents: number | null;
};

export const STUDENT_BANDS: readonly StudentBand[] = [
  { code: "up_to_200", label: "Up to 200", minStudents: 1, maxStudents: 200 },
  { code: "201_to_500", label: "201–500", minStudents: 201, maxStudents: 500 },
  { code: "501_to_1000", label: "501–1,000", minStudents: 501, maxStudents: 1000 },
  { code: "over_1000", label: "1,000+", minStudents: 1001, maxStudents: null },
] as const;

export const TIER_PRICES_MWK: Readonly<Record<SubscriptionTier, Readonly<Record<StudentBandCode, number | null>>>> = {
  basic: { up_to_200: 150_000, "201_to_500": 280_000, "501_to_1000": 450_000, over_1000: null },
  standard: { up_to_200: 220_000, "201_to_500": 400_000, "501_to_1000": 650_000, over_1000: null },
  premium: { up_to_200: 300_000, "201_to_500": 550_000, "501_to_1000": 900_000, over_1000: null },
} as const;

export const TIER_FEATURES: Readonly<Record<SubscriptionTier, readonly string[]>> = {
  basic: [
    "students.records",
    "classes.management",
    "attendance.registers",
    "academics.exams",
    "academics.report_cards",
  ],
  standard: [
    "students.records",
    "classes.management",
    "attendance.registers",
    "academics.exams",
    "academics.report_cards",
    "parent.portal",
    "finance.fee_management",
    "timetables.management",
    "communications.announcements",
  ],
  premium: [
    "students.records",
    "classes.management",
    "attendance.registers",
    "academics.exams",
    "academics.report_cards",
    "parent.portal",
    "finance.fee_management",
    "timetables.management",
    "communications.announcements",
    "payments.mobile_money",
    "campuses.multiple",
    "support.priority",
  ],
} as const;

export type AddonCode =
  | "parent_portal"
  | "mobile_money_collection"
  | "additional_campus"
  | "staff_training"
  | "sms_bundle";

export const ADDON_FEATURES: Readonly<Record<AddonCode, readonly string[]>> = {
  parent_portal: ["parent.portal"],
  mobile_money_collection: ["payments.mobile_money"],
  additional_campus: ["campuses.multiple"],
  staff_training: [],
  sms_bundle: ["communications.sms"],
} as const;

export type AddonPricing =
  | { model: "fixed_per_term"; amountMwk: number }
  | { model: "fixed_once"; amountMwk: number }
  | { model: "provider_cost_plus_markup"; markupPercent: number };

export type AddonDefinition = {
  code: AddonCode;
  name: string;
  description: string;
  pricing: AddonPricing;
  availableFor: readonly (SubscriptionTier | "all")[];
  includedIn: readonly SubscriptionTier[];
  notes: string;
};

export const ADDONS: readonly AddonDefinition[] = [
  {
    code: "parent_portal",
    name: "Parent portal",
    description: "Parent access to published results and outstanding fee balances.",
    pricing: { model: "fixed_per_term", amountMwk: 50_000 },
    availableFor: ["basic"],
    includedIn: ["standard", "premium"],
    notes: "Included in Standard and Premium; optional for Basic.",
  },
  {
    code: "mobile_money_collection",
    name: "Mobile money fee collection",
    description: "Enable supported mobile money collection workflows for school fees.",
    pricing: { model: "fixed_per_term", amountMwk: 50_000 },
    availableFor: ["basic", "standard"],
    includedIn: ["premium"],
    notes: "Payment-provider transaction, settlement and withdrawal charges are separate and passed through transparently.",
  },
  {
    code: "additional_campus",
    name: "Additional campus",
    description: "Extend a Basic or Standard subscription to one additional campus.",
    pricing: { model: "fixed_per_term", amountMwk: 100_000 },
    availableFor: ["basic", "standard"],
    includedIn: ["premium"],
    notes: "Premium includes multi-campus capability. More complex campus groups may require a custom quote.",
  },
  {
    code: "staff_training",
    name: "Additional staff training",
    description: "An additional scheduled staff training session beyond the agreed implementation package.",
    pricing: { model: "fixed_once", amountMwk: 50_000 },
    availableFor: ["all"],
    includedIn: [],
    notes: "One session; travel or venue costs, if applicable, must be quoted separately and approved.",
  },
  {
    code: "sms_bundle",
    name: "SMS bundle",
    description: "Prepaid SMS messaging for school communications.",
    pricing: { model: "provider_cost_plus_markup", markupPercent: 20 },
    availableFor: ["all"],
    includedIn: [],
    notes: "Final bundle rates depend on the selected SMS provider. Do not sell at a fixed rate until provider costs are verified.",
  },
] as const;

export const IMPLEMENTATION_FEES = {
  minimumMwk: 150_000,
  maximumMwk: 250_000,
  waivedForFirstSchools: 5,
  waiverRequiresApproval: true,
} as const;

export const ANNUAL_PREPAYMENT_DISCOUNT_PERCENT = 10;
export const ANNUAL_PREPAYMENT_TERMS = 3;

export type PriceQuote =
  | { kind: "fixed"; tier: SubscriptionTier; studentBand: StudentBandCode; amountMwk: number; billingPeriod: "term" }
  | { kind: "custom_quote"; tier: SubscriptionTier; studentBand: "over_1000"; billingPeriod: "term" };

export function getStudentBand(studentCount: number): StudentBand {
  if (!Number.isSafeInteger(studentCount) || studentCount < 1) {
    throw new RangeError("Student count must be a positive whole number.");
  }
  const band = STUDENT_BANDS.find((item) => studentCount >= item.minStudents
    && (item.maxStudents === null || studentCount <= item.maxStudents));
  if (!band) throw new RangeError("No student pricing band is defined for this count.");
  return band;
}

export function quoteSubscription(tier: SubscriptionTier, studentCount: number): PriceQuote {
  const band = getStudentBand(studentCount);
  const amountMwk = TIER_PRICES_MWK[tier][band.code];
  if (amountMwk === null) {
    return { kind: "custom_quote", tier, studentBand: "over_1000", billingPeriod: "term" };
  }
  return { kind: "fixed", tier, studentBand: band.code, amountMwk, billingPeriod: "term" };
}

export function isFeatureIncluded(tier: SubscriptionTier, featureKey: string): boolean {
  return (TIER_FEATURES[tier] as readonly string[]).includes(featureKey);
}

export function isAddonIncluded(tier: SubscriptionTier, addonCode: AddonCode): boolean {
  return ADDONS.find((addon) => addon.code === addonCode)?.includedIn.includes(tier) ?? false;
}

export function isAddonAvailable(tier: SubscriptionTier, addonCode: AddonCode): boolean {
  const addon = ADDONS.find((item) => item.code === addonCode);
  if (!addon || isAddonIncluded(tier, addonCode)) return false;
  return addon.availableFor.includes("all") || addon.availableFor.includes(tier);
}

export function quoteSmsBundle(providerCostMwk: number): number {
  if (!Number.isSafeInteger(providerCostMwk) || providerCostMwk < 0) {
    throw new RangeError("SMS provider cost must be a non-negative whole MWK amount.");
  }
  return Math.ceil(providerCostMwk * (1 + 20 / 100));
}

export function applyAnnualPrepaymentDiscount(termTotalMwk: number): number {
  if (!Number.isSafeInteger(termTotalMwk) || termTotalMwk < 0) {
    throw new RangeError("Term total must be a non-negative whole MWK amount.");
  }
  const annualTotal = termTotalMwk * ANNUAL_PREPAYMENT_TERMS;
  return Math.round(annualTotal * (1 - ANNUAL_PREPAYMENT_DISCOUNT_PERCENT / 100));
}
