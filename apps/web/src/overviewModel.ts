// Pure, dependency-free logic for the Overview dashboard.
// Permissions are authoritative: nothing here looks at role names.

export type OverviewPlan = {
  /** True when at least one dashboard section is available to this member. */
  hasContent: boolean;
  // Needs-attention sources
  leaveReview: boolean;
  ownLeave: boolean;
  payrollApproval: boolean;
  draftAssessments: boolean;
  draftNotices: boolean;
  invoices: boolean;
  // Key figures
  activeStudents: boolean;
  emptyClasses: boolean;
  // Content
  recentStudents: boolean;
  financeSummary: boolean;
  latestNotices: boolean;
  // Quick actions
  actions: {
    registerStudent: boolean;
    recordAttendance: boolean;
    createInvoice: boolean;
    recordPayment: boolean;
    postNotice: boolean;
    inviteMember: boolean;
    enterMarks: boolean;
  };
  /** Teachers/staff who can act on academics but are not school managers. */
  showAssignmentNote: boolean;
};

export function getOverviewPlan(permissions: readonly string[]): OverviewPlan {
  const has = (permission: string) => permissions.includes(permission);
  // Capabilities, not role names. "users:manage" is the capability the Staff and Assessments
  // modules use for school-wide review/management. Both owners and administrators hold it.
  // "school:manage" only governs school settings (owner-only today) and does not by itself
  // unlock people, leave, assessment or invitation management.
  const manager = has("users:manage");
  const finance = has("finance:read");
  // The Finance page only renders its controls for members who can read; write alone gets no shortcuts.
  const financeWrite = finance && has("finance:write");
  // get_school_notices requires notices:read, so anything that loads notices needs it too.
  const noticesRead = has("notices:read");
  const students = has("students:read");
  const academics = has("academics:read");
  const academicsWrite = has("academics:write");

  const plan: OverviewPlan = {
    hasContent: false,
    // Mirrors the Staff module: managers review school-wide requests; others see their own.
    leaveReview: manager && has("staff:read"),
    ownLeave: !(manager && has("staff:read")) && has("staff:leave:request"),
    payrollApproval: has("staff:payroll:read") && has("staff:payroll:approve"),
    // Publishing drafts is a school-management task; teachers must not see school-wide drafts as their own.
    draftAssessments: manager && academics && academicsWrite,
    draftNotices: noticesRead && has("notices:write"),
    invoices: finance,
    activeStudents: students,
    emptyClasses: manager && students && academics,
    recentStudents: students,
    financeSummary: finance,
    latestNotices: noticesRead,
    actions: {
      registerStudent: has("students:write") && academics,
      recordAttendance: has("attendance:write") && academics,
      createInvoice: financeWrite,
      recordPayment: financeWrite,
      postNotice: noticesRead && has("notices:write"),
      inviteMember: manager,
      enterMarks: academicsWrite && academics,
    },
    showAssignmentNote: !manager && academicsWrite,
  };
  plan.hasContent = plan.leaveReview || plan.ownLeave || plan.payrollApproval || plan.draftAssessments
    || plan.draftNotices || plan.invoices || plan.activeStudents || plan.recentStudents || plan.latestNotices
    || Object.values(plan.actions).some(Boolean);
  return plan;
}

export type InvoiceLike = {
  invoice_id: string; invoice_number: string; student_id: string; due_date: string | null;
  currency_code: string; invoice_total: number; paid_total: number; outstanding_balance: number;
};
export type CurrencyTotals = {
  currency: string; invoiced: number; paid: number; outstanding: number; overdueCount: number; overdueAmount: number;
};

/** Totals are kept strictly per currency. Different currencies are never added together. */
export function summariseInvoices(invoices: readonly InvoiceLike[], today: string): CurrencyTotals[] {
  const byCurrency = new Map<string, CurrencyTotals>();
  for (const invoice of invoices) {
    const code = invoice.currency_code;
    const row = byCurrency.get(code) ?? { currency: code, invoiced: 0, paid: 0, outstanding: 0, overdueCount: 0, overdueAmount: 0 };
    row.invoiced += Number(invoice.invoice_total);
    row.paid += Number(invoice.paid_total);
    if (invoice.outstanding_balance > 0) {
      row.outstanding += Number(invoice.outstanding_balance);
      if (invoice.due_date && invoice.due_date < today) {
        row.overdueCount += 1;
        row.overdueAmount += Number(invoice.outstanding_balance);
      }
    }
    byCurrency.set(code, row);
  }
  return [...byCurrency.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

/** Overdue = unpaid balance and a due date before today (same rule as the Finance module's filter). */
export function overdueInvoices<T extends InvoiceLike>(invoices: readonly T[], today: string, limit = 5): T[] {
  return invoices
    .filter((invoice) => invoice.outstanding_balance > 0 && invoice.due_date !== null && invoice.due_date < today)
    .sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)))
    .slice(0, limit);
}

export type ClassLike = { id: string; name: string; stream: string | null; status: string; academic_year_id?: string };
export type EnrolmentLike = { class_id: string; academic_year_id: string; status: string };

/**
 * Active classes in the active year that have no active enrolment.
 * Returns null when the answer cannot be calculated accurately (no active year, or the
 * enrolment list reached the loader's hard cap and may be incomplete).
 */
export function classesWithoutStudents(
  classes: readonly ClassLike[], enrolments: readonly EnrolmentLike[], activeYearId: string | undefined, enrolmentCap = 10000,
): ClassLike[] | null {
  if (!activeYearId || enrolments.length >= enrolmentCap) return null;
  const occupied = new Set(enrolments.filter((item) => item.status === "active" && item.academic_year_id === activeYearId).map((item) => item.class_id));
  return classes.filter((item) => item.status === "active" && item.academic_year_id === activeYearId && !occupied.has(item.id));
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Collects every page of a paged endpoint. Returns only when a short page confirms completion.
 * If the cap is reached without that confirmation the list may be partial, so it throws instead of
 * returning data that would understate totals (same rule as the Finance module).
 */
export async function collectAllPages<T>(
  fetchPage: (offset: number) => Promise<T[]>, pageSize = 100, cap = 10000,
): Promise<T[]> {
  const all: T[] = [];
  for (let offset = 0; offset < cap; offset += pageSize) {
    const rows = await fetchPage(offset);
    all.push(...rows);
    if (rows.length < pageSize) return all;
  }
  throw new Error(`This school has more than ${cap.toLocaleString("en-MW")} issued invoices. Open Finance to narrow the report; partial totals are not shown.`);
}

// ---------------------------------------------------------------------------
// Scope isolation. Data is always stored together with the scope it was loaded for
// and is only ever returned for that same scope, so a school, user or academic-year
// change can never show the previous scope's records (not even for one render).
// ---------------------------------------------------------------------------

/** Scope identity for a piece of loaded data: authenticated user, school and any extra dimension (e.g. academic year). */
export function sectionScope(userId: string, schoolId: string, extra = ""): string {
  return JSON.stringify([userId, schoolId, extra]);
}

export type SectionState<T> = { scope: string; status: "idle" | "loading" | "ready" | "error"; data: T | null; error: string };

export function idleSection<T>(scope: string): SectionState<T> {
  return { scope, status: "idle", data: null, error: "" };
}

/** What a render may show: stored state only if it belongs to the current scope; otherwise a clean loading state. */
export function viewSection<T>(stored: SectionState<T>, scope: string, enabled: boolean): SectionState<T> {
  if (!enabled) return idleSection<T>(scope);
  if (stored.scope !== scope) return { scope, status: "loading", data: null, error: "" };
  return stored;
}

/** Start (or restart) loading. Data is kept only for a retry/refresh of the same scope; a new scope starts empty. */
export function beginSection<T>(stored: SectionState<T>, scope: string): SectionState<T> {
  return { scope, status: "loading", data: stored.scope === scope ? stored.data : null, error: "" };
}

/** Apply a finished request. A response for a scope that is no longer current is discarded. */
export function settleSection<T>(stored: SectionState<T>, scope: string, result: { ok: true; data: T } | { ok: false; error: string }): SectionState<T> {
  if (stored.scope !== scope) return stored;
  return result.ok ? { scope, status: "ready", data: result.data, error: "" } : { scope, status: "error", data: null, error: result.error };
}

/** Parent-level equivalent for plain values (workspace records, permissions). */
export type Scoped<T> = { scope: string; value: T };
export function scopedValue<T>(stored: Scoped<T>, scope: string, fallback: T): T {
  return stored.scope === scope ? stored.value : fallback;
}
