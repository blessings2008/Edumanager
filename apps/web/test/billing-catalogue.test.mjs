import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import ts from "typescript";

// Node 22.12 cannot import .ts directly: transpile the pure module with the repo's TypeScript.
const source = await readFile(new URL("../src/billingCatalogue.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const dir = await mkdtemp(join(tmpdir(), "billing-catalogue-"));
const file = join(dir, "billingCatalogue.mjs");
await writeFile(file, outputText);
const c = await import(pathToFileURL(file).href);

test("price matrix matches the agreed commercial model exactly", () => {
  const expected = {
    basic: [150000, 280000, 450000], standard: [220000, 400000, 650000], premium: [300000, 550000, 900000],
  };
  for (const [plan, prices] of Object.entries(expected)) {
    assert.deepEqual([c.termPrice(plan, 200), c.termPrice(plan, 500), c.termPrice(plan, 1000)], prices);
  }
});

test("student population picks the bracket, including the boundaries", () => {
  const id = (n) => c.bracketForStudents(n)?.id;
  assert.equal(id(1), "upto200"); assert.equal(id(200), "upto200"); assert.equal(id(201), "201to500");
  assert.equal(id(500), "201to500"); assert.equal(id(501), "501to1000"); assert.equal(id(1000), "501to1000");
  assert.equal(id(1001), "over1000");
  for (const bad of [0, -5, 1.5, NaN, Infinity]) assert.equal(c.bracketForStudents(bad), null);
});

test("schools above 1,000 students are always a custom quotation", () => {
  for (const plan of c.PLAN_CODES) assert.equal(c.termPrice(plan, 1001), null);
  const quote = c.buildQuote({ plan: "premium", students: 2500, cycle: "termly" });
  assert.equal(quote.custom, true);
  assert.match(quote.reason, /custom quotation/i);
  assert.equal(c.formatMwk(null), "Custom");
});

test("annual billing is three terms less 10%", () => {
  assert.equal(c.annualFromTerm(150000), 405000);
  assert.equal(c.annualFromTerm(900000), 2430000);
  assert.equal(c.cyclePrice("standard", 300, "annual"), 1080000);
  assert.equal(c.cyclePrice("standard", 300, "termly"), 400000);
});

test("package features are cumulative and use the agreed wording", () => {
  assert.deepEqual(c.allPlanFeatures("basic"), ["Student management", "Classes", "Attendance", "Examinations", "Report cards", "Announcements", "Manual fee recording"]);
  assert.equal(c.allPlanFeatures("standard").length, 10);
  assert.ok(c.allPlanFeatures("standard").includes("Parent portal"));
  assert.ok(!c.allPlanFeatures("standard").includes("Mobile-money collection"));
  assert.equal(c.allPlanFeatures("premium").length, 13);
  assert.equal(c.includedPlan("basic"), null); assert.equal(c.includedPlan("premium"), "standard");
});

test("plan entitlement flags are cumulative and never include unpackaged modules", () => {
  assert.deepEqual(Object.keys(c.planEntitlements("basic")).sort(), ["academics", "attendance", "communications", "finance_manual_recording", "students"]);
  assert.ok(c.planEntitlements("standard").parent_portal && c.planEntitlements("standard").finance && c.planEntitlements("standard").finance_manual_recording && c.planEntitlements("standard").communications);
  assert.ok(!("mobile_money" in c.planEntitlements("standard")));
  assert.ok(c.planEntitlements("premium").mobile_money && c.planEntitlements("premium").multi_campus && c.planEntitlements("premium").priority_support);
  for (const plan of c.PLAN_CODES) for (const key of ["payroll", "staff", "transfers"]) assert.ok(!(key in c.planEntitlements(plan)));
});

test("only selected add-ons are charged", () => {
  const quote = c.buildQuote({ plan: "basic", students: 150, cycle: "termly" });
  assert.equal(quote.lines.length, 1);
  assert.equal(quote.total, 150000);
});

test("add-on prices and the included-in-plan rules", () => {
  const all = { students: 150, cycle: "termly", parentPortal: true, mobileMoney: true, extraCampuses: 2, trainingSessions: 3 };
  const basic = c.buildQuote({ plan: "basic", ...all });
  assert.equal(basic.perTermRecurring, 150000 + 50000 + 50000 + 200000);
  assert.equal(basic.oneOffTotal, 150000);
  assert.equal(basic.total, 600000);
  const standard = c.buildQuote({ plan: "standard", ...all });
  assert.ok(!standard.lines.some((l) => l.key === "parentPortal"), "parent portal is already in Standard");
  assert.ok(standard.lines.some((l) => l.key === "mobileMoney"));
  const premium = c.buildQuote({ plan: "premium", ...all });
  assert.ok(!premium.lines.some((l) => l.key === "parentPortal" || l.key === "mobileMoney"), "both are already in Premium");
  assert.equal(premium.perTermRecurring, 300000 + 200000);
  assert.equal(c.addOnIncluded("parentPortal", "basic"), false);
  assert.equal(c.addOnIncluded("mobileMoney", "standard"), false);
});

test("annual quote: recurring items ×3 less 10%; training is not multiplied or discounted", () => {
  const quote = c.buildQuote({ plan: "basic", students: 150, cycle: "annual", parentPortal: true, trainingSessions: 2 });
  assert.equal(quote.perTermRecurring, 200000);
  assert.equal(quote.recurringBeforeDiscount, 600000);
  assert.equal(quote.annualDiscount, 60000);
  assert.equal(quote.recurringTotal, 540000);
  assert.equal(quote.oneOffTotal, 100000);
  assert.equal(quote.total, 640000);
  const termly = c.buildQuote({ plan: "basic", students: 150, cycle: "termly" });
  assert.equal(termly.annualDiscount, 0);
});

test("setup, migration, SMS and provider charges are never priced in a quote", () => {
  const quote = c.buildQuote({ plan: "premium", students: 400, cycle: "termly" });
  const text = quote.notices.join(" ");
  assert.match(text, /Setup and data-migration/); assert.match(text, /SMS.*20%/); assert.match(text, /provider/i);
  assert.ok(quote.lines.every((l) => ["plan", "parentPortal", "mobileMoney", "campuses", "training"].includes(l.key)));
});

test("fractional or negative add-on counts are ignored", () => {
  const quote = c.buildQuote({ plan: "basic", students: 100, cycle: "termly", extraCampuses: 1.5, trainingSessions: -2 });
  assert.equal(quote.lines.length, 1);
});

test("catalogue targets: 18 fixed-price versions with correct amounts", () => {
  const targets = c.catalogueTargets();
  assert.equal(targets.length, 18);
  const t = targets.find((x) => x.planCode === "standard" && x.bracket.id === "201to500" && x.interval === "annual");
  assert.equal(t.amount, 1080000);
  assert.deepEqual(t.limits, { maxStudents: 500 });
  assert.ok(targets.every((x) => x.amount > 0 && Number.isInteger(x.amount)));
});

test("setup steps create only what is missing and activate drafts", () => {
  const all = c.catalogueSetupSteps([]);
  assert.equal(all.filter((s) => s.kind === "create-plan").length, 3);
  assert.equal(all.filter((s) => s.kind === "create-version").length, 18);
  assert.equal(all.filter((s) => s.kind === "activate-version").length, 18);
  const complete = c.catalogueTargets().reduce((acc, t) => {
    let plan = acc.find((p) => p.code === t.planCode);
    if (!plan) { plan = { code: t.planCode, versions: [] }; acc.push(plan); }
    plan.versions.push({ id: `${t.planCode}-${t.amount}-${t.interval}`, status: "active", amount: t.amount, currency: "MWK", billingInterval: t.interval, entitlements: t.entitlements, limits: t.limits });
    return acc;
  }, []);
  assert.deepEqual(c.catalogueSetupSteps(complete), []);
  complete[0].versions[0].status = "draft";
  const steps = c.catalogueSetupSteps(complete);
  assert.equal(steps.length, 1); assert.equal(steps[0].kind, "activate-version");
  complete[1].versions.pop();
  assert.equal(c.catalogueSetupSteps(complete).filter((s) => s.kind === "create-version").length, 1);
});

test("active version lookup needs plan, interval, currency and exact price", () => {
  const plans = [{ code: "standard", versions: [
    { id: "a", status: "active", amount: 400000, currency: "MWK", billingInterval: "termly", entitlements: c.planEntitlements("standard"), limits: { maxStudents: 500 } },
    { id: "b", status: "draft", amount: 220000, currency: "MWK", billingInterval: "termly", entitlements: c.planEntitlements("standard"), limits: { maxStudents: 200 } },
    { id: "c", status: "active", amount: 400000, currency: "USD", billingInterval: "annual", entitlements: c.planEntitlements("standard"), limits: { maxStudents: 500 } },
  ] }];
  assert.equal(c.activeVersionFor(plans, "standard", 300, "termly").id, "a");
  assert.equal(c.activeVersionFor(plans, "standard", 100, "termly"), null, "draft versions are not assignable");
  assert.equal(c.activeVersionFor(plans, "standard", 300, "annual"), null);
  assert.equal(c.activeVersionFor(plans, "standard", 1500, "termly"), null, "custom has no catalogue version");
});

const NOW = Date.parse("2026-12-17T08:00:00Z");
const inv = (o) => ({ id: "i", subscriptionId: "s1", status: "issued", currency: "MWK", outstanding: 100, dueAt: "2026-12-20T00:00:00Z", billingPeriodStart: "2026-09-01T00:00:00Z", ...o });

test("billing summary keeps currencies separate and ignores void or settled invoices", () => {
  const s = c.billingSummary([inv({}), inv({ outstanding: 50.25 }), inv({ currency: "USD", outstanding: 10 }), inv({ status: "void" }), inv({ status: "paid", outstanding: 0 })], NOW);
  assert.deepEqual(s.outstanding.sort((a, b) => a.currency.localeCompare(b.currency)), [{ currency: "MWK", amount: 150.25 }, { currency: "USD", amount: 10 }]);
});

test("overdue detection uses server status or a passed due date with money outstanding", () => {
  assert.equal(c.isOverdue(inv({ status: "overdue" }), NOW), true);
  assert.equal(c.isOverdue(inv({ dueAt: "2026-12-01T00:00:00Z" }), NOW), true);
  assert.equal(c.isOverdue(inv({ status: "partially_paid", dueAt: "2026-12-01T00:00:00Z" }), NOW), true);
  assert.equal(c.isOverdue(inv({}), NOW), false);
  assert.equal(c.isOverdue(inv({ status: "paid", outstanding: 0, dueAt: "2026-01-01T00:00:00Z" }), NOW), false);
  assert.equal(c.isOverdue(inv({ status: "void", dueAt: "2026-01-01T00:00:00Z" }), NOW), false);
});

test("attention lists: schools without a plan and active subscriptions with no invoice for the current period", () => {
  const sub = (id, over = {}) => ({ id, status: "active", periodStart: "2026-09-01T00:00:00Z", periodEnd: "2026-12-31T00:00:00Z", ...over });
  const schools = [{ schoolId: "a", subscription: null }, { schoolId: "b", subscription: sub("s1") }, { schoolId: "c", subscription: sub("s2") },
    { schoolId: "d", subscription: sub("s3", { status: "suspended" }) }, { schoolId: "e", subscription: sub("s4", { periodEnd: null }) }];
  assert.deepEqual(c.schoolsWithoutSubscription(schools).map((x) => x.schoolId), ["a"]);
  assert.deepEqual(c.subscriptionsNeedingInvoice(schools, [inv({ subscriptionId: "s1" })]).map((x) => x.schoolId), ["c"]);
  assert.deepEqual(c.subscriptionsNeedingInvoice(schools, [inv({ subscriptionId: "s1", billingPeriodStart: "2026-01-01T00:00:00Z" })]).map((x) => x.schoolId), ["b", "c"]);
});


test("catalogue setup ignores retired, archived and metadata-mismatched versions", () => {
  const target = c.catalogueTargets().find((item) => item.planCode === "basic" && item.bracket.id === "upto200" && item.interval === "termly");
  const plan = { code: "basic", versions: [
    { id: "retired", status: "retired", amount: target.amount, currency: "MWK", billingInterval: "termly", entitlements: target.entitlements, limits: target.limits },
    { id: "archived", status: "archived", amount: target.amount, currency: "MWK", billingInterval: "termly", entitlements: target.entitlements, limits: target.limits },
    { id: "wrong-limits", status: "active", amount: target.amount, currency: "MWK", billingInterval: "termly", entitlements: target.entitlements, limits: { maxStudents: 9999 } },
  ] };
  assert.equal(c.findTargetVersion([plan], target), null);
  const steps = c.catalogueSetupSteps([plan]);
  assert.ok(steps.some((step) => step.kind === "create-version" && step.target.planCode === "basic" && step.target.bracket.id === "upto200" && step.target.interval === "termly"));
});

test("catalogue setup accepts only exact active or draft versions and prefers active", () => {
  const target = c.catalogueTargets().find((item) => item.planCode === "basic" && item.bracket.id === "upto200" && item.interval === "termly");
  const plan = { code: "basic", versions: [
    { id: "draft", status: "draft", amount: target.amount, currency: "MWK", billingInterval: "termly", entitlements: target.entitlements, limits: target.limits },
    { id: "active", status: "active", amount: target.amount, currency: "MWK", billingInterval: "termly", entitlements: target.entitlements, limits: target.limits },
  ] };
  assert.equal(c.findTargetVersion([plan], target).id, "active");
  assert.equal(c.activeVersionFor([plan], "basic", 100, "termly").id, "active");
});

test("plain-language labels", () => {
  assert.equal(c.plainStatus("past_due"), "Payment overdue");
  assert.equal(c.plainStatus("issued"), "Awaiting payment");
  assert.equal(c.plainStatus("something_new"), "something new");
  assert.deepEqual(c.entitlementLabels({ students: true, finance: false, mobile_money: true }), ["Student management", "Mobile-money collection"]);
  assert.deepEqual(c.entitlementLabels(null), []);
});

test("eligible add-ons and the audit note only mention what is actually chargeable", () => {
  assert.deepEqual(c.eligibleAddOns("basic"), { parentPortal: true, mobileMoney: true });
  assert.deepEqual(c.eligibleAddOns("standard"), { parentPortal: false, mobileMoney: true });
  assert.deepEqual(c.eligibleAddOns("premium"), { parentPortal: false, mobileMoney: false });
  assert.equal(c.addOnNote({ plan: "standard" }), "");
  assert.equal(c.addOnNote({ plan: "premium", parentPortal: true, mobileMoney: true }), "", "included add-ons are not recorded as extras");
  assert.equal(c.addOnNote({ plan: "basic", parentPortal: true, extraCampuses: 1, trainingSessions: 2 }),
    "Add-ons agreed (recorded only, not invoiced): Parent portal, 1 additional campus, 2 training sessions.");
  assert.equal(c.bracketPricingStudents("201to500"), 201);
  for (const b of c.PRICED_BRACKETS) assert.equal(c.termPrice("basic", c.bracketPricingStudents(b.id)), c.TERM_PRICES.basic[b.id]);
});

test("revenue collected is per currency and ignores void and unpaid invoices", () => {
  const r = c.revenueCollected([
    { status: "paid", currency: "MWK", paidTotal: 400000 }, { status: "partially_paid", currency: "MWK", paidTotal: 100000.5 },
    { status: "void", currency: "MWK", paidTotal: 999 }, { status: "issued", currency: "MWK", paidTotal: 0 }, { status: "paid", currency: "USD", paidTotal: 20 },
  ]);
  assert.deepEqual(r.sort((a, b) => a.currency.localeCompare(b.currency)), [{ currency: "MWK", amount: 500000.5 }, { currency: "USD", amount: 20 }]);
  assert.deepEqual(c.revenueCollected([]), []);
});

test("pending subscriptions start in the future; there is no separate pending status", () => {
  const sub = (id, status, periodStart) => ({ schoolId: id, subscription: { id, status, periodStart, periodEnd: "2027-12-31T00:00:00Z" } });
  const schools = [sub("a", "active", "2027-01-05T00:00:00Z"), sub("b", "active", "2026-09-01T00:00:00Z"), sub("c", "suspended", "2027-01-05T00:00:00Z"), { schoolId: "d", subscription: null }, sub("e", "active", null)];
  assert.deepEqual(c.pendingSubscriptions(schools, Date.parse("2026-12-17T00:00:00Z")).map((x) => x.schoolId), ["a"]);
});
