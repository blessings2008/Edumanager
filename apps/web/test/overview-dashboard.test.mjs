import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { classesWithoutStudents, getOverviewPlan, overdueInvoices, plural, summariseInvoices } from "../src/overviewModel.ts";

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
