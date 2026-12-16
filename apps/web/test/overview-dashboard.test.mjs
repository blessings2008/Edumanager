import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

// CI runs Node 22.12, which cannot import .ts directly. Transpile the pure model with the repo's own
// TypeScript (no behaviour change, no mocks) and import the result.
const source = await readFile(new URL("../src/overviewModel.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const dir = await mkdtemp(join(tmpdir(), "overview-model-"));
const file = join(dir, "overviewModel.mjs");
await writeFile(file, outputText);
const { beginSection, classesWithoutStudents, collectAllPages, getOverviewPlan, idleSection, overdueInvoices, plural, scopedValue, sectionScope, settleSection, summariseInvoices, viewSection } = await import(pathToFileURL(file).href);

// Default permission sets from supabase private.school_role_permissions (used as test inputs only).
const OWNER = ["school:read","school:manage","users:manage","students:read","students:write","attendance:read","attendance:write","academics:read","academics:write","finance:read","finance:write","reports:read","notices:read","notices:write","staff:read","staff:leave:request","staff:payroll:read","staff:payroll:manage","staff:payroll:approve"];
const ADMIN_NO_APPROVE = OWNER.filter((p) => p !== "staff:payroll:approve" && p !== "school:manage");
const TEACHER = ["school:read","students:read","attendance:read","attendance:write","academics:read","academics:write","notices:read","staff:read","staff:leave:request"];
const STAFF = ["school:read","students:read","students:write","attendance:read","attendance:write","academics:read","finance:read","reports:read","notices:read","notices:write","staff:read","staff:leave:request"];
const PORTAL = ["portal:self:read"];

test("owner sees every management source and every action", () => {
  const plan = getOverviewPlan(OWNER);
  assert.ok(plan.leaveReview && plan.payrollApproval && plan.draftAssessments && plan.draftNotices && plan.invoices && plan.emptyClasses);
  assert.ok(Object.values(plan.actions).every(Boolean));
  assert.equal(plan.ownLeave, false, "managers review requests instead of listing their own");
});

test("payroll approvals need approve AND read; role names never grant access", () => {
  assert.equal(getOverviewPlan(ADMIN_NO_APPROVE).payrollApproval, false);
  assert.equal(getOverviewPlan(["staff:payroll:approve"]).payrollApproval, false);
  assert.equal(getOverviewPlan(["staff:payroll:read", "staff:payroll:approve"]).payrollApproval, true);
  assert.equal(getOverviewPlan(["school_owner", "school_admin", "teacher"]).hasContent, false);
});

test("teacher gets no school-wide management data, only own leave, notices and permitted actions", () => {
  const plan = getOverviewPlan(TEACHER);
  assert.equal(plan.draftAssessments, false);
  assert.equal(plan.leaveReview, false);
  assert.equal(plan.invoices, false);
  assert.equal(plan.emptyClasses, false);
  assert.equal(plan.ownLeave, true);
  assert.equal(plan.latestNotices, true);
  assert.equal(plan.showAssignmentNote, true);
  assert.deepEqual({ ...plan.actions }, { registerStudent: false, recordAttendance: true, createInvoice: false, recordPayment: false, postNotice: false, inviteMember: false, enterMarks: true });
});

test("finance read-only user has figures but no write actions", () => {
  const plan = getOverviewPlan(["finance:read"]);
  assert.ok(plan.financeSummary && plan.invoices && plan.hasContent);
  assert.equal(plan.actions.createInvoice, false);
  assert.equal(plan.actions.recordPayment, false);
});

test("finance write user gets create invoice and record payment", () => {
  const plan = getOverviewPlan(["finance:read", "finance:write"]);
  assert.ok(plan.actions.createInvoice && plan.actions.recordPayment);
  assert.equal(getOverviewPlan(["finance:write"]).invoices, false, "write without read shows no figures");
});

test("overlapping permissions compose: teacher who is also finance read sees both sets", () => {
  const plan = getOverviewPlan([...TEACHER, "finance:read"]);
  assert.ok(plan.ownLeave && plan.invoices && plan.actions.enterMarks && plan.latestNotices);
  assert.equal(plan.actions.createInvoice, false);
});

test("school staff keep students, finance read and notice posting", () => {
  const plan = getOverviewPlan(STAFF);
  assert.ok(plan.recentStudents && plan.invoices && plan.draftNotices && plan.actions.registerStudent && plan.actions.postNotice);
  assert.equal(plan.leaveReview, false);
});

test("student and guardian portal members get no dashboard content (existing panel stays)", () => {
  const plan = getOverviewPlan(PORTAL);
  assert.equal(plan.hasContent, false);
  assert.equal(getOverviewPlan([]).hasContent, false);
});

const inv = (id, cur, total, paid, due) => ({ invoice_id: id, invoice_number: `INV-${id}`, student_id: "s", due_date: due, currency_code: cur, invoice_total: total, paid_total: paid, outstanding_balance: total - paid });

test("invoice totals are separated by currency and never combined", () => {
  const rows = summariseInvoices([
    inv("1", "MWK", 100000, 40000, "2026-10-01"),
    inv("2", "USD", 500, 0, "2026-10-01"),
    inv("3", "MWK", 50000, 50000, "2026-10-01"),
    inv("4", "MWK", 20000, 0, "2027-01-01"),
  ], "2026-12-15");
  assert.equal(rows.length, 2);
  const mwk = rows.find((r) => r.currency === "MWK");
  const usd = rows.find((r) => r.currency === "USD");
  assert.deepEqual({ ...mwk }, { currency: "MWK", invoiced: 170000, paid: 90000, outstanding: 80000, overdueCount: 1, overdueAmount: 60000 });
  assert.deepEqual({ ...usd }, { currency: "USD", invoiced: 500, paid: 0, outstanding: 500, overdueCount: 1, overdueAmount: 500 });
});

test("overdue list excludes paid and not-yet-due invoices, oldest first, capped", () => {
  const list = overdueInvoices([
    inv("a", "MWK", 10, 0, "2026-11-01"), inv("b", "MWK", 10, 10, "2026-01-01"), inv("c", "MWK", 10, 0, "2026-12-15"),
    inv("d", "MWK", 10, 0, null), inv("e", "MWK", 10, 0, "2026-09-01"),
  ], "2026-12-15", 5);
  assert.deepEqual(list.map((i) => i.invoice_id), ["e", "a"]);
});

test("classes without students use active enrolments in the active year only", () => {
  const classes = [
    { id: "c1", name: "Form 1", stream: null, status: "active", academic_year_id: "y1" },
    { id: "c2", name: "Form 2", stream: null, status: "active", academic_year_id: "y1" },
    { id: "c3", name: "Form 3", stream: null, status: "archived", academic_year_id: "y1" },
    { id: "c4", name: "Old", stream: null, status: "active", academic_year_id: "y0" },
  ];
  const enrolments = [
    { class_id: "c1", academic_year_id: "y1", status: "active" },
    { class_id: "c2", academic_year_id: "y1", status: "transferred" },
  ];
  assert.deepEqual(classesWithoutStudents(classes, enrolments, "y1").map((c) => c.id), ["c2"]);
  assert.equal(classesWithoutStudents(classes, enrolments, undefined), null);
  assert.equal(classesWithoutStudents(classes, new Array(10000).fill(enrolments[0]), "y1"), null, "truncated enrolments are not trusted");
});

test("plural helper", () => { assert.equal(plural(1, "leave request"), "1 leave request"); assert.equal(plural(2, "leave request"), "2 leave requests"); });

test("workspace keeps the setup lock, navigation links and student profile links", async () => {
  const workspace = await readFile(new URL("../src/SchoolWorkspace.tsx", import.meta.url), "utf8");
  assert.match(workspace, /setupComplete && page === "Overview" && overviewPlan\.hasContent/);
  assert.match(workspace, /Finish setting up your school/);
  assert.match(workspace, /setSelectedStudentId\(studentId\)/);
  assert.match(workspace, /!canReadWorkspaceData && !overviewPlan\.hasContent && page === "Overview"/);
});

// ---- PR #131 review corrections ----
test("pagination: a short final page confirms completion and returns every row", async () => {
  const pages = [[1, 2], [3, 4], [5]];
  assert.deepEqual(await collectAllPages(async (offset) => pages[offset / 2] ?? [], 2, 6), [1, 2, 3, 4, 5]);
  assert.deepEqual(await collectAllPages(async (offset) => [[1, 2], [3, 4], []][offset / 2] ?? [], 2, 6), [1, 2, 3, 4], "an empty page also confirms completion");
});

test("pagination: reaching the cap without a short page throws and never returns partial data", async () => {
  const calls = [];
  await assert.rejects(
    collectAllPages(async (offset) => { calls.push(offset); return [1, 2]; }, 2, 6),
    /more than 6 issued invoices|partial totals are not shown/,
  );
  assert.deepEqual(calls, [0, 2, 4], "stops at the cap");
  await assert.rejects(collectAllPages(async () => new Array(100).fill(0), 100, 10000), /partial totals are not shown/);
});

test("pagination: a failing page propagates its error", async () => {
  await assert.rejects(collectAllPages(async (offset) => { if (offset >= 2) throw new Error("boom"); return [1, 2]; }, 2, 10), /boom/);
});

test("finance shortcuts need read AND write: read-only, read/write and write-only", () => {
  const readOnly = getOverviewPlan(["finance:read"]);
  assert.ok(readOnly.invoices && readOnly.financeSummary);
  assert.equal(readOnly.actions.createInvoice, false);
  assert.equal(readOnly.actions.recordPayment, false);

  const readWrite = getOverviewPlan(["finance:read", "finance:write"]);
  assert.ok(readWrite.invoices && readWrite.actions.createInvoice && readWrite.actions.recordPayment);

  const writeOnly = getOverviewPlan(["finance:write"]);
  assert.equal(writeOnly.invoices, false);
  assert.equal(writeOnly.financeSummary, false);
  assert.equal(writeOnly.actions.createInvoice, false);
  assert.equal(writeOnly.actions.recordPayment, false);
  assert.equal(writeOnly.hasContent, false, "write-only finance members get no finance content");
});

test("notices: drafts, latest notices and the post-notice shortcut all need notices:read", () => {
  const writeOnly = getOverviewPlan(["notices:write"]);
  assert.equal(writeOnly.draftNotices, false, "would call get_school_notices without read permission");
  assert.equal(writeOnly.latestNotices, false);
  assert.equal(writeOnly.actions.postNotice, false);
  assert.equal(writeOnly.hasContent, false);

  const readOnly = getOverviewPlan(["notices:read"]);
  assert.ok(readOnly.latestNotices);
  assert.equal(readOnly.draftNotices, false);
  assert.equal(readOnly.actions.postNotice, false);

  const both = getOverviewPlan(["notices:read", "notices:write"]);
  assert.ok(both.latestNotices && both.draftNotices && both.actions.postNotice);
});

test("administrator capabilities: owner and administrator permission sets both get the management sections", () => {
  // school_admin in supabase/migrations: users:manage but NOT school:manage.
  const admin = getOverviewPlan(ADMIN_NO_APPROVE);
  assert.ok(admin.leaveReview && admin.draftAssessments && admin.emptyClasses && admin.actions.inviteMember);
  assert.equal(ADMIN_NO_APPROVE.includes("school:manage"), false);
  const owner = getOverviewPlan(OWNER);
  assert.ok(owner.leaveReview && owner.draftAssessments && owner.emptyClasses && owner.actions.inviteMember);
});

test("school:manage without users:manage does not unlock people, leave, assessment or invitation sections", () => {
  // school:manage governs school settings only; the management sections follow users:manage.
  const settingsOnly = getOverviewPlan(["school:read", "school:manage", "students:read", "academics:read", "academics:write", "staff:read"]);
  assert.equal(settingsOnly.leaveReview, false);
  assert.equal(settingsOnly.draftAssessments, false);
  assert.equal(settingsOnly.emptyClasses, false);
  assert.equal(settingsOnly.actions.inviteMember, false);
  // ...and users:manage without school:manage does.
  const peopleManager = getOverviewPlan(["school:read", "users:manage", "students:read", "academics:read", "academics:write", "staff:read"]);
  assert.ok(peopleManager.leaveReview && peopleManager.draftAssessments && peopleManager.emptyClasses && peopleManager.actions.inviteMember);
});

// ---- PR #131 final review: scope isolation ----
// These drive the same pure state machine that useSection() uses (view -> begin -> settle), replaying
// what React does on each render/effect, so "old data can never appear under the new scope" is asserted directly.
const INVOICES_A = [{ invoice_number: "INV-SCHOOL-A" }];
const INVOICES_B = [{ invoice_number: "INV-SCHOOL-B" }];

function harness(initialScope) {
  let stored = idleSection(initialScope);
  return {
    get stored() { return stored; },
    view: (scope, enabled = true) => viewSection(stored, scope, enabled),
    begin: (scope) => { stored = beginSection(stored, scope); },
    settle: (scope, result) => { stored = settleSection(stored, scope, result); },
  };
}

test("scope key separates user, school and extra dimension", () => {
  assert.notEqual(sectionScope("u1", "A"), sectionScope("u1", "B"));
  assert.notEqual(sectionScope("u1", "A"), sectionScope("u2", "A"));
  assert.notEqual(sectionScope("u1", "A", "2026"), sectionScope("u1", "A", "2027"));
  assert.equal(sectionScope("u1", "A", "2026"), sectionScope("u1", "A", "2026"));
  assert.notEqual(sectionScope("a|b", "c"), sectionScope("a", "b|c"), "no delimiter collisions");
});

test("school A -> school B while B's request is pending: A's data is never visible under B", () => {
  const A = sectionScope("u1", "school-A"), B = sectionScope("u1", "school-B");
  const h = harness(A);
  h.begin(A); h.settle(A, { ok: true, data: INVOICES_A });
  assert.deepEqual(h.view(A).data, INVOICES_A);

  // Render right after the switch, BEFORE any effect has run: must already be clean.
  let seen = h.view(B);
  assert.equal(seen.data, null);
  assert.equal(seen.status, "loading");
  // Effect starts B's request; still pending.
  h.begin(B);
  seen = h.view(B);
  assert.equal(seen.data, null);
  assert.equal(seen.status, "loading");
  assert.equal(h.stored.data, null, "stored data is cleared, not just hidden");
  // B resolves.
  h.settle(B, { ok: true, data: INVOICES_B });
  assert.deepEqual(h.view(B).data, INVOICES_B);
});

test("a late response from school A cannot land after switching to school B", () => {
  const A = sectionScope("u1", "school-A"), B = sectionScope("u1", "school-B");
  const h = harness(A);
  h.begin(A);            // A request in flight
  h.begin(B);            // user switches school before A answers
  h.settle(A, { ok: true, data: INVOICES_A });   // A answers late (the effect's `active` flag is also false)
  assert.equal(h.view(B).data, null);
  assert.equal(h.view(B).status, "loading");
  h.settle(A, { ok: false, error: "A failed late" });
  assert.equal(h.view(B).error, "", "a late error from A is discarded too");
  h.settle(B, { ok: true, data: INVOICES_B });
  assert.deepEqual(h.view(B).data, INVOICES_B);
});

test("switching authenticated users in the same school isolates personal data (own leave requests)", () => {
  const U1 = sectionScope("user-1", "school-A"), U2 = sectionScope("user-2", "school-A");
  const h = harness(U1);
  h.begin(U1); h.settle(U1, { ok: true, data: [{ request_id: "user-1-leave" }] });
  assert.equal(h.view(U2).data, null, "same school and same permissions, different user");
  assert.equal(h.view(U2).status, "loading");
  h.begin(U2);
  assert.equal(h.view(U2).data, null);
  h.settle(U1, { ok: true, data: [{ request_id: "user-1-leave" }] });
  assert.equal(h.view(U2).data, null, "late user-1 response is dropped");
  h.settle(U2, { ok: true, data: [{ request_id: "user-2-leave" }] });
  assert.deepEqual(h.view(U2).data, [{ request_id: "user-2-leave" }]);
});

test("switching academic years while assessments are loading never shows the previous year's assessments", () => {
  const Y2026 = sectionScope("u1", "school-A", "year-2026"), Y2027 = sectionScope("u1", "school-A", "year-2027");
  const h = harness(Y2026);
  h.begin(Y2026); h.settle(Y2026, { ok: true, data: [{ assessment_id: "2026-draft", assessment_status: "draft" }] });
  assert.equal(h.view(Y2027).data, null);
  h.begin(Y2027);
  assert.equal(h.view(Y2027).data, null);
  assert.equal(h.view(Y2027).status, "loading");
  // 2026 reload that was in flight answers late:
  h.settle(Y2026, { ok: true, data: [{ assessment_id: "2026-late", assessment_status: "draft" }] });
  assert.equal(h.view(Y2027).data, null);
  h.settle(Y2027, { ok: true, data: [{ assessment_id: "2027-draft", assessment_status: "draft" }] });
  assert.deepEqual(h.view(Y2027).data.map((x) => x.assessment_id), ["2027-draft"]);
});

test("retrying a failed request in the same scope stays in that scope and recovers", () => {
  const A = sectionScope("u1", "school-A");
  const h = harness(A);
  h.begin(A); h.settle(A, { ok: false, error: "Finance records could not be loaded." });
  assert.equal(h.view(A).status, "error");
  assert.equal(h.view(A).data, null);
  h.begin(A);                              // user presses "Try again"
  assert.equal(h.view(A).status, "loading");
  assert.equal(h.view(A).error, "", "old error cleared while retrying");
  h.settle(A, { ok: true, data: INVOICES_A });
  assert.deepEqual(h.view(A).data, INVOICES_A);
});

test("refreshing the same scope intentionally keeps existing data on screen while reloading", () => {
  const A = sectionScope("u1", "school-A");
  const h = harness(A);
  h.begin(A); h.settle(A, { ok: true, data: INVOICES_A });
  h.begin(A);                              // refresh, same scope
  assert.equal(h.view(A).status, "loading");
  assert.deepEqual(h.view(A).data, INVOICES_A, "same-scope refresh keeps data (intentional, no flicker)");
});

test("a disabled section (permission removed) never exposes data, even for the same scope", () => {
  const A = sectionScope("u1", "school-A");
  const h = harness(A);
  h.begin(A); h.settle(A, { ok: true, data: INVOICES_A });
  const hidden = h.view(A, false);
  assert.equal(hidden.status, "idle");
  assert.equal(hidden.data, null);
});

test("parent workspace: records and permissions loaded for another school or user are never returned", () => {
  const A = sectionScope("u1", "school-A"), B = sectionScope("u1", "school-B"), U2A = sectionScope("u2", "school-A");
  const ready = { scope: A, value: { status: "ready", data: { students: ["A-student"] } } };
  const loading = { status: "loading" };
  assert.deepEqual(scopedValue(ready, A, loading), ready.value);
  assert.equal(scopedValue(ready, B, loading), loading, "new school -> loading, not school A's records");
  assert.equal(scopedValue(ready, U2A, loading), loading, "new user -> loading, not the previous user's records");
  const perms = { scope: A, value: { items: ["finance:read"], loaded: true } };
  assert.deepEqual(scopedValue(perms, B, { items: [], loaded: false }), { items: [], loaded: false }, "A's permissions are not applied to B");
});

test("workspace and dashboard wire the scope in (no reliance on effects to clear old data)", async () => {
  const workspace = await readFile(new URL("../src/SchoolWorkspace.tsx", import.meta.url), "utf8");
  assert.match(workspace, /const workspaceScope = sectionScope\(session\.user\.id, selectedSchoolId\)/);
  assert.match(workspace, /scopedValue<LoadState>\(rawState, workspaceScope/);
  assert.match(workspace, /scopedValue\(rawPermissions, workspaceScope/);
  assert.match(workspace, /id="workspace-main-content" tabIndex=\{-1\} key=\{workspaceScope\}/);
  assert.match(workspace, /userId=\{session\.user\.id\}/);
  const dashboard = await readFile(new URL("../src/OverviewDashboard.tsx", import.meta.url), "utf8");
  assert.match(dashboard, /sectionScope\(userId, schoolId, activeYear\?\.id \?\? ""\)/, "assessments are scoped by academic year");
  assert.match(dashboard, /viewSection\(stored, scope, enabled\)/);
  assert.doesNotMatch(dashboard, /data: current\.data/, "the old keep-everything pattern is gone");
});
