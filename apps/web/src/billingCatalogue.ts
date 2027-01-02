/**
 * EduManager platform pricing: the commercial model agreed by Tambala Technologies.
 *
 * Pure and dependency-free so it can be unit-tested. Nothing here talks to the API or the database.
 * It describes what Tambala charges schools for using EduManager. It has nothing to do with the fees
 * that parents owe a school (that is the school's own fee-management module).
 *
 * The prices, brackets, feature lists and add-on rules below are authoritative. Do not change them
 * without a new commercial decision.
 */

export const CURRENCY = "MWK";
export const ANNUAL_TERMS = 3;
export const ANNUAL_DISCOUNT_PERCENT = 10;

export type PlanCode = "basic" | "standard" | "premium";
export type BracketId = "upto200" | "201to500" | "501to1000" | "over1000";
export type BillingCycle = "termly" | "annual";

export const PLAN_CODES: PlanCode[] = ["basic", "standard", "premium"];
export const PLAN_NAMES: Record<PlanCode, string> = { basic: "Basic", standard: "Standard", premium: "Premium" };

export type Bracket = { id: BracketId; label: string; min: number; max: number | null };
export const BRACKETS: Bracket[] = [
  { id: "upto200", label: "Up to 200 students", min: 1, max: 200 },
  { id: "201to500", label: "201–500 students", min: 201, max: 500 },
  { id: "501to1000", label: "501–1,000 students", min: 501, max: 1000 },
  { id: "over1000", label: "Above 1,000 students", min: 1001, max: null },
];
/** Brackets that have a fixed catalogue price. Above 1,000 is always a custom quotation. */
export const PRICED_BRACKETS = BRACKETS.filter((bracket) => bracket.id !== "over1000");

/** Price per academic term, in whole MWK. */
export const TERM_PRICES: Record<PlanCode, Record<Exclude<BracketId, "over1000">, number>> = {
  basic: { upto200: 150_000, "201to500": 280_000, "501to1000": 450_000 },
  standard: { upto200: 220_000, "201to500": 400_000, "501to1000": 650_000 },
  premium: { upto200: 300_000, "201to500": 550_000, "501to1000": 900_000 },
};

/** What each plan adds. Standard includes Basic; Premium includes Standard. */
export const PLAN_OWN_FEATURES: Record<PlanCode, string[]> = {
  basic: ["Student management", "Classes", "Attendance", "Examinations", "Report cards", "Timetables", "Announcements", "Manual fee recording"],
  standard: ["Fee management", "Parent portal"],
  premium: ["Mobile-money collection", "Multi-campus support", "Priority support"],
};
const INCLUDES: Record<PlanCode, PlanCode | null> = { basic: null, standard: "basic", premium: "standard" };

export function includedPlan(code: PlanCode): PlanCode | null { return INCLUDES[code]; }
/** Every feature a plan includes, including those inherited from lower plans. */
export function allPlanFeatures(code: PlanCode): string[] {
  const inherited = INCLUDES[code] ? allPlanFeatures(INCLUDES[code] as PlanCode) : [];
  return [...inherited, ...PLAN_OWN_FEATURES[code]];
}

/**
 * Feature flags recorded on a plan version. Keys that already exist in docs/PLATFORM_ENTITLEMENT_MODULE_MAP.md
 * reuse those names. mobile_money, multi_campus and priority_support are NEW and not yet recognised by any
 * enforcement code. Enforcement is off, so they are descriptive only for now.
 * Staff, payroll and transfers are not part of any agreed package, so no plan sets them.
 */
const OWN_FLAGS: Record<PlanCode, string[]> = {
  basic: ["students", "academics", "attendance", "communications", "finance_manual_recording"],
  standard: ["finance", "parent_portal"],
  premium: ["mobile_money", "multi_campus", "priority_support"],
};
export function planEntitlements(code: PlanCode): Record<string, true> {
  const flags: Record<string, true> = {};
  let cursor: PlanCode | null = code;
  while (cursor) { for (const key of OWN_FLAGS[cursor]) flags[key] = true; cursor = INCLUDES[cursor]; }
  return flags;
}
const FLAG_LABELS: Record<string, string> = {
  students: "Student management", academics: "Classes, examinations, report cards and timetables", attendance: "Attendance",
  finance: "Fee management", finance_manual_recording: "Manual fee recording", communications: "Announcements", parent_portal: "Parent portal",
  mobile_money: "Mobile-money collection", multi_campus: "Multi-campus support", priority_support: "Priority support",
  staff: "Staff administration", payroll: "Payroll", transfers: "Student transfers",
};
/** Human labels for the flags set to true on a plan version. Unknown keys are shown as given. */
export function entitlementLabels(entitlements: Record<string, unknown> | null | undefined): string[] {
  if (!entitlements || typeof entitlements !== "object") return [];
  return Object.entries(entitlements).filter(([, on]) => on === true).map(([key]) => FLAG_LABELS[key] ?? key.replaceAll("_", " "));
}

export function bracketForStudents(count: number): Bracket | null {
  if (!Number.isInteger(count) || count < 1) return null;
  return BRACKETS.find((bracket) => count >= bracket.min && (bracket.max === null || count <= bracket.max)) ?? null;
}

/** Price per term for a plan and student population, or null when the school needs a custom quotation. */
export function termPrice(plan: PlanCode, students: number): number | null {
  const bracket = bracketForStudents(students);
  if (!bracket || bracket.id === "over1000") return null;
  return TERM_PRICES[plan][bracket.id];
}

/** Annual billing is three academic terms less the approved 10% discount. */
export function annualFromTerm(termAmount: number): number {
  return Math.round((termAmount * ANNUAL_TERMS * (100 - ANNUAL_DISCOUNT_PERCENT)) / 100);
}
export function cyclePrice(plan: PlanCode, students: number, cycle: BillingCycle): number | null {
  const term = termPrice(plan, students);
  if (term === null) return null;
  return cycle === "annual" ? annualFromTerm(term) : term;
}

export type AddOnKey = "parentPortal" | "mobileMoney" | "campuses" | "training" | "sms";
export const ADD_ON_PRICES = { parentPortal: 50_000, mobileMoney: 50_000, campus: 100_000, trainingSession: 50_000 } as const;
export const SMS_MARKUP_PERCENT = 20;

/** Whether an add-on can be bought on a plan. Parent portal and mobile money are already included higher up. */
export function addOnIncluded(add: "parentPortal" | "mobileMoney", plan: PlanCode): boolean {
  if (add === "parentPortal") return plan !== "basic";
  return plan === "premium";
}

export type QuoteInput = {
  plan: PlanCode; students: number; cycle: BillingCycle;
  parentPortal?: boolean; mobileMoney?: boolean; extraCampuses?: number; trainingSessions?: number;
};
export type QuoteLine = { key: string; label: string; detail: string; amount: number; kind: "recurring" | "one-off" };
export type Quote =
  | { custom: true; bracket: Bracket | null; reason: string }
  | {
    custom: false; bracket: Bracket; lines: QuoteLine[];
    perTermRecurring: number; recurringBeforeDiscount: number; annualDiscount: number; recurringTotal: number;
    oneOffTotal: number; total: number; cycle: BillingCycle; notices: string[];
  };

const SEPARATE_NOTICES = [
  "Setup and data-migration fees are quoted separately for each school.",
  "SMS is charged at the provider's actual cost plus 20%.",
  "Payment-provider charges for mobile-money collection are separate.",
];
const count = (value: number | undefined) => (Number.isInteger(value) && (value as number) > 0 ? (value as number) : 0);

/**
 * Builds a quote from the agreed model. Only selected add-ons are charged. Recurring items are priced per term;
 * annual billing multiplies the recurring items by three terms and applies the 10% discount to them.
 * Training is per session and is never multiplied or discounted. Setup, migration, SMS and provider fees are not priced here.
 */
export function buildQuote(input: QuoteInput): Quote {
  const bracket = bracketForStudents(input.students);
  if (!bracket) return { custom: true, bracket: null, reason: "Enter the number of students to see pricing." };
  if (bracket.id === "over1000") return { custom: true, bracket, reason: "Schools above 1,000 students need a custom quotation." };
  const base = TERM_PRICES[input.plan][bracket.id];
  const lines: QuoteLine[] = [{ key: "plan", label: `${PLAN_NAMES[input.plan]} plan`, detail: `${bracket.label}, per term`, amount: base, kind: "recurring" }];
  if (input.parentPortal && !addOnIncluded("parentPortal", input.plan)) lines.push({ key: "parentPortal", label: "Parent portal", detail: "Add-on, per term", amount: ADD_ON_PRICES.parentPortal, kind: "recurring" });
  if (input.mobileMoney && !addOnIncluded("mobileMoney", input.plan)) lines.push({ key: "mobileMoney", label: "Mobile-money collection", detail: "Add-on, per term, excluding provider charges", amount: ADD_ON_PRICES.mobileMoney, kind: "recurring" });
  const campuses = count(input.extraCampuses);
  if (campuses) lines.push({ key: "campuses", label: `Additional campus × ${campuses}`, detail: "Add-on, per term per campus", amount: campuses * ADD_ON_PRICES.campus, kind: "recurring" });
  const sessions = count(input.trainingSessions);
  if (sessions) lines.push({ key: "training", label: `Training × ${sessions}`, detail: "Per session, charged once", amount: sessions * ADD_ON_PRICES.trainingSession, kind: "one-off" });
  const perTermRecurring = lines.filter((line) => line.kind === "recurring").reduce((sum, line) => sum + line.amount, 0);
  const oneOffTotal = lines.filter((line) => line.kind === "one-off").reduce((sum, line) => sum + line.amount, 0);
  const recurringBeforeDiscount = input.cycle === "annual" ? perTermRecurring * ANNUAL_TERMS : perTermRecurring;
  const annualDiscount = input.cycle === "annual" ? recurringBeforeDiscount - annualFromTerm(perTermRecurring) : 0;
  const recurringTotal = recurringBeforeDiscount - annualDiscount;
  return {
    custom: false, bracket, lines, perTermRecurring, recurringBeforeDiscount, annualDiscount, recurringTotal,
    oneOffTotal, total: recurringTotal + oneOffTotal, cycle: input.cycle, notices: SEPARATE_NOTICES,
  };
}

export function formatMwk(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return "Custom";
  return `MWK ${new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 }).format(amount)}`;
}

// ---- Matching the catalogue against what exists in the database (read-only helpers) -------------------------

export type CatalogueTarget = {
  planCode: PlanCode; bracket: Bracket; interval: BillingCycle; amount: number;
  limits: Record<string, number>; entitlements: Record<string, true>;
};
/** Every fixed-price (plan, bracket, cycle) combination: 3 plans × 3 brackets × 2 cycles = 18 versions. */
export function catalogueTargets(): CatalogueTarget[] {
  const targets: CatalogueTarget[] = [];
  for (const planCode of PLAN_CODES) for (const bracket of PRICED_BRACKETS) for (const interval of ["termly", "annual"] as BillingCycle[]) {
    const term = TERM_PRICES[planCode][bracket.id as Exclude<BracketId, "over1000">];
    targets.push({
      planCode, bracket, interval, amount: interval === "annual" ? annualFromTerm(term) : term,
      limits: { maxStudents: bracket.max as number }, entitlements: planEntitlements(planCode),
    });
  }
  return targets;
}

export type PlanLike = { code: string; versions: {
  id: string; status: string; amount: number | null; currency: string; billingInterval: string;
  entitlements?: Record<string, unknown>; limits?: Record<string, unknown>;
}[] };
export type VersionLike = PlanLike["versions"][number];

function sameRecord(actual: Record<string, unknown> | undefined, expected: Record<string, unknown>): boolean {
  if (!actual) return false;
  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected).sort();
  return actualKeys.length === expectedKeys.length
    && actualKeys.every((key, index) => key === expectedKeys[index] && actual[key] === expected[key]);
}
function matchesCatalogueTarget(version: VersionLike, target: CatalogueTarget): boolean {
  return version.currency === CURRENCY
    && version.billingInterval === target.interval
    && version.amount === target.amount
    && sameRecord(version.entitlements, target.entitlements)
    && sameRecord(version.limits, target.limits);
}

/** Return a usable matching version; retired/archived versions and mismatched entitlements or limits never count. */
export function findTargetVersion(plans: PlanLike[], target: CatalogueTarget): VersionLike | null {
  const plan = plans.find((item) => item.code === target.planCode);
  const matches = plan?.versions.filter((version) =>
    matchesCatalogueTarget(version, target) && ["active", "draft"].includes(version.status),
  ) ?? [];
  return matches.find((version) => version.status === "active") ?? matches[0] ?? null;
}
/** The active version a school would be assigned for this plan, student population and billing cycle. */
export function activeVersionFor(plans: PlanLike[], plan: PlanCode, students: number, cycle: BillingCycle): VersionLike | null {
  const amount = cyclePrice(plan, students, cycle);
  if (amount === null) return null;
  const target = catalogueTargets().find((item) => item.planCode === plan && item.interval === cycle && item.amount === amount);
  if (!target) return null;
  const found = findTargetVersion(plans, target);
  return found?.status === "active" ? found : null;
}
export type SetupStep = { kind: "create-plan"; planCode: PlanCode } | { kind: "create-version"; target: CatalogueTarget } | { kind: "activate-version"; target: CatalogueTarget };
/** What still has to be done to realise the agreed catalogue. Empty only when every exact version is active. */
export function catalogueSetupSteps(plans: PlanLike[]): SetupStep[] {
  const steps: SetupStep[] = [];
  for (const planCode of PLAN_CODES) if (!plans.some((plan) => plan.code === planCode)) steps.push({ kind: "create-plan", planCode });
  for (const target of catalogueTargets()) {
    const existing = findTargetVersion(plans, target);
    if (!existing) { steps.push({ kind: "create-version", target }); steps.push({ kind: "activate-version", target }); }
    else if (existing.status === "draft") steps.push({ kind: "activate-version", target });
  }
  return steps;
}

// ---- Overview helpers --------------------------------------------------------------------------------------

export type InvoiceLike = { id: string; subscriptionId: string; status: string; currency: string; outstanding: number; dueAt: string | null; billingPeriodStart: string | null };
export type SchoolLike = { schoolId: string; subscription: { id: string; status: string; periodStart: string | null; periodEnd: string | null } | null };

export function isOverdue(invoice: InvoiceLike, now: number): boolean {
  if (invoice.status === "overdue") return true;
  if (invoice.outstanding <= 0 || !["issued", "partially_paid"].includes(invoice.status) || !invoice.dueAt) return false;
  const due = Date.parse(invoice.dueAt);
  return Number.isFinite(due) && due < now;
}
/** Outstanding totals per currency (never mixed) and the number of overdue invoices. */
export function billingSummary(invoices: InvoiceLike[], now: number) {
  const outstanding = new Map<string, number>();
  let overdue = 0;
  for (const invoice of invoices) {
    if (invoice.status === "void" || invoice.outstanding <= 0) continue;
    outstanding.set(invoice.currency, Math.round(((outstanding.get(invoice.currency) ?? 0) + invoice.outstanding) * 100) / 100);
    if (isOverdue(invoice, now)) overdue += 1;
  }
  return { outstanding: [...outstanding.entries()].map(([currency, amount]) => ({ currency, amount })), overdue };
}
export function schoolsWithoutSubscription<T extends SchoolLike>(schools: T[]): T[] { return schools.filter((school) => !school.subscription); }
/** Active subscriptions whose current period has no invoice yet. The server stays the authority on duplicates. */
export function subscriptionsNeedingInvoice<T extends SchoolLike>(schools: T[], invoices: InvoiceLike[]): T[] {
  return schools.filter((school) => {
    const sub = school.subscription;
    if (!sub || sub.status !== "active" || !sub.periodStart || !sub.periodEnd) return false;
    const start = Date.parse(sub.periodStart);
    return !invoices.some((invoice) => invoice.subscriptionId === sub.id && invoice.billingPeriodStart !== null && Date.parse(invoice.billingPeriodStart) === start);
  });
}

export function plainStatus(status: string): string {
  const labels: Record<string, string> = {
    trialing: "Trial", active: "Active", past_due: "Payment overdue", grace: "Grace period", suspended: "Suspended",
    cancelled: "Cancelled", expired: "Expired", issued: "Awaiting payment", partially_paid: "Part paid", paid: "Paid",
    overdue: "Overdue", void: "Void", draft: "Draft", retired: "Retired", archived: "Archived",
  };
  return labels[status] ?? status.replaceAll("_", " ");
}

// ---- Assignment wizard and overview helpers ---------------------------------------------------------------

export function bracketById(id: BracketId): Bracket { return BRACKETS.find((bracket) => bracket.id === id) as Bracket; }
/** Any student count inside the bracket prices identically, so the bracket's lower bound stands in for it. */
export function bracketPricingStudents(id: BracketId): number { return bracketById(id).min; }

/** Which per-term add-ons can still be bought on a plan (the others are already included). */
export function eligibleAddOns(plan: PlanCode): { parentPortal: boolean; mobileMoney: boolean } {
  return { parentPortal: !addOnIncluded("parentPortal", plan), mobileMoney: !addOnIncluded("mobileMoney", plan) };
}

/**
 * A short, plain-text record of the add-ons agreed with a school. The backend has no add-on storage and invoices bill only the
 * plan price, so this note is written into the existing audit reason. It is a record, not a charge. Empty when nothing was selected.
 */
export function addOnNote(input: { plan: PlanCode; parentPortal?: boolean; mobileMoney?: boolean; extraCampuses?: number; trainingSessions?: number }): string {
  const parts: string[] = [];
  if (input.parentPortal && !addOnIncluded("parentPortal", input.plan)) parts.push("Parent portal");
  if (input.mobileMoney && !addOnIncluded("mobileMoney", input.plan)) parts.push("Mobile-money collection");
  const campuses = count(input.extraCampuses);
  if (campuses) parts.push(`${campuses} additional campus${campuses === 1 ? "" : "es"}`);
  const sessions = count(input.trainingSessions);
  if (sessions) parts.push(`${sessions} training session${sessions === 1 ? "" : "s"}`);
  return parts.length ? `Add-ons agreed (recorded only, not invoiced): ${parts.join(", ")}.` : "";
}

export type PaidInvoiceLike = { status: string; currency: string; paidTotal: number };
/** Money recorded as received, per currency (never mixed). Void invoices are ignored. */
export function revenueCollected(invoices: PaidInvoiceLike[]): { currency: string; amount: number }[] {
  const totals = new Map<string, number>();
  for (const invoice of invoices) {
    if (invoice.status === "void" || !(invoice.paidTotal > 0)) continue;
    totals.set(invoice.currency, Math.round(((totals.get(invoice.currency) ?? 0) + invoice.paidTotal) * 100) / 100);
  }
  return [...totals.entries()].map(([currency, amount]) => ({ currency, amount }));
}

/** Subscriptions that are set up but whose billing period has not started yet. The backend has no separate "pending" status. */
export function pendingSubscriptions<T extends SchoolLike>(schools: T[], now: number): T[] {
  return schools.filter((school) => {
    const sub = school.subscription;
    if (!sub || !["active", "trialing"].includes(sub.status) || !sub.periodStart) return false;
    const start = Date.parse(sub.periodStart);
    return Number.isFinite(start) && start > now;
  });
}
