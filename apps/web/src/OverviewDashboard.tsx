import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import {
  AlertTriangle, ArrowRight, CalendarDays, CheckCircle2, ClipboardCheck, Layers3, Megaphone, PenLine, Plus,
  ReceiptText, RefreshCw, UserPlus, Users, Wallet,
} from "lucide-react";
import { supabase } from "./supabase";
import {
  beginSection, classesWithoutStudents, collectAllPages, getOverviewPlan, idleSection, overdueInvoices, plural, sectionScope, settleSection, summariseInvoices, viewSection,
  type InvoiceLike, type SectionState,
} from "./overviewModel";
import "./overview.css";

type Year = { id: string; name: string; status: string };
type Term = { id: string; name: string; academic_year_id: string; starts_on: string | null; ends_on: string | null; status: string };
type SchoolClass = { id: string; name: string; stream: string | null; status: string; academic_year_id?: string };
type Student = { id: string; student_id_number: string; admission_number: string; first_name: string; last_name: string; other_names: string | null; status: string };
type Enrolment = { class_id: string; academic_year_id: string; status: string };
type Invoice = InvoiceLike & { issue_date: string };
type LeaveRequest = { request_id: string; staff_name?: string; leave_type: string; start_date: string; end_date: string; request_status: string; created_at: string };
type PayrollRun = { id: string; status: string };
type Assessment = { assessment_id: string; assessment_status: "draft" | "published" };
type Notice = { notice_id: string; title: string; category: string; notice_status: string; published_at: string | null; created_at: string };

export type OverviewDashboardProps = {
  schoolId: string;
  /** Authenticated user; part of every section's data scope. */
  userId: string;
  accessToken: string;
  apiUrl: string;
  permissions: string[];
  years: Year[];
  terms: Term[];
  classes: SchoolClass[];
  students: Student[];
  enrolments: Enrolment[];
  /** Labels of the pages this member can open (the workspace's own navigation gating). */
  availablePages: string[];
  onNavigate: (page: string, target?: "leave") => void;
  onOpenStudent: (studentId: string) => void;
  onRegisterStudent?: () => void;
};

type Section<T> = { status: SectionState<T>["status"]; data: T | null; error: string; reload: () => void };

/**
 * Loads one independent section. A failure here never affects any other section.
 * State is tagged with its scope (user + school + any extra dimension such as the academic year):
 * data loaded for another scope is never shown, and late responses for an old scope are discarded.
 * Retrying the same scope keeps the existing data on screen while it reloads.
 */
function useSection<T>(enabled: boolean, scope: string, load: () => Promise<T>): Section<T> {
  const [stored, setStored] = useState<SectionState<T>>(() => idleSection<T>(scope));
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    if (!enabled) { setStored(idleSection<T>(scope)); return; }
    let active = true;
    setStored((current) => beginSection(current, scope));
    loadRef.current()
      .then((data) => { if (active) setStored((current) => settleSection(current, scope, { ok: true, data })); })
      .catch((reason: unknown) => { if (active) setStored((current) => settleSection(current, scope, { ok: false, error: reason instanceof Error ? reason.message : "This section could not be loaded." })); });
    return () => { active = false; };
  }, [enabled, scope, tick]);
  const reload = useCallback(() => setTick((value) => value + 1), []);
  const view = viewSection(stored, scope, enabled);
  return { status: view.status, data: view.data, error: view.error, reload };
}

async function rpcRows<T>(name: string, args: Record<string, unknown>, failure: string): Promise<T[]> {
  if (!supabase) throw new Error(failure);
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(failure);
  return Array.isArray(data) ? data as T[] : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function fetchInvoices(apiUrl: string, schoolId: string, token: string): Promise<Invoice[]> {
  return collectAllPages<Invoice>(async (offset) => {
    const response = await fetch(`${apiUrl}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/invoices?limit=100&offset=${offset}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, cache: "no-store",
    });
    if (!response.ok) throw new Error(response.status === 403 ? "Your account does not have permission to view finance records." : "Finance records could not be loaded.");
    const body: unknown = await response.json();
    if (!isRecord(body) || !Array.isArray(body.data)) throw new Error("The finance response was incomplete.");
    const rows = body.data.filter((row): row is Record<string, unknown> => isRecord(row)
      && typeof row.invoice_id === "string" && typeof row.invoice_number === "string" && typeof row.student_id === "string"
      && typeof row.currency_code === "string" && typeof row.invoice_total === "number"
      && typeof row.paid_total === "number" && typeof row.outstanding_balance === "number");
    if (rows.length !== body.data.length) throw new Error("EduManager received an invalid finance record.");
    return rows.map((row) => ({
      invoice_id: row.invoice_id as string, invoice_number: row.invoice_number as string, student_id: row.student_id as string,
      issue_date: typeof row.issue_date === "string" ? row.issue_date : "", due_date: typeof row.due_date === "string" ? row.due_date : null,
      currency_code: row.currency_code as string, invoice_total: row.invoice_total as number,
      paid_total: row.paid_total as number, outstanding_balance: row.outstanding_balance as number,
    }));
  });
}

function money(amount: number, currency: string): string {
  try { return new Intl.NumberFormat("en-MW", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount); }
  catch { return `${currency} ${amount.toLocaleString("en-MW")}`; }
}
function shortDate(value: string | null): string {
  if (!value) return "Not set";
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("en-MW", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Blantyre" }).format(date);
}
const studentLabel = (student: Student) => [student.first_name, student.other_names, student.last_name].filter(Boolean).join(" ");

function SectionError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div className="ov-error" role="alert"><span>{message}</span><button type="button" onClick={onRetry}><RefreshCw size={14} /> Try again</button></div>;
}
function Skeleton({ rows = 2 }: { rows?: number }) {
  return <div className="ov-skeleton" aria-busy="true" aria-label="Loading">{Array.from({ length: rows }, (_, index) => <span key={index} />)}</div>;
}

type AttentionItem = { key: string; label: string; detail: string; page: string; tone: "warn" | "info" };

export default function OverviewDashboard(props: OverviewDashboardProps) {
  const { schoolId, userId, accessToken, apiUrl, permissions, years, terms, classes, students, enrolments, availablePages, onNavigate, onOpenStudent, onRegisterStudent } = props;
  const plan = useMemo(() => getOverviewPlan(permissions), [permissions]);
  const today = useMemo(() => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Blantyre" }), []);
  const can = (page: string) => availablePages.includes(page);
  const activeYear = years.find((year) => year.status === "active");
  const activeTerm = activeYear ? terms.find((term) => term.academic_year_id === activeYear.id && term.status === "active") : undefined;

  const scope = sectionScope(userId, schoolId);
  const invoices = useSection(plan.invoices, scope, () => fetchInvoices(apiUrl, schoolId, accessToken));
  const leaveReview = useSection(plan.leaveReview, scope, () => rpcRows<LeaveRequest>("get_school_staff_leave_requests", { p_school_id: schoolId }, "Leave requests could not be loaded."));
  const ownLeave = useSection(plan.ownLeave, scope, () => rpcRows<LeaveRequest>("get_my_staff_leave_requests", { p_school_id: schoolId }, "Your leave requests could not be loaded."));
  const payroll = useSection(plan.payrollApproval, scope, () => rpcRows<PayrollRun>("get_school_payroll_runs", { p_school_id: schoolId }, "Payroll runs could not be loaded."));
  const assessments = useSection(plan.draftAssessments, sectionScope(userId, schoolId, activeYear?.id ?? ""), () => rpcRows<Assessment>("get_school_assessments", { p_school_id: schoolId, p_academic_year_id: activeYear?.id ?? null, p_term_id: null, p_class_id: null }, "Assessments could not be loaded."));
  const noticesWanted = plan.latestNotices || plan.draftNotices;
  const notices = useSection(noticesWanted, scope, () => rpcRows<Notice>("get_school_notices", { p_school_id: schoolId, p_status: "all", p_category: null, p_search: null, p_limit: 200 }, "Notices could not be loaded."));

  const sections = [invoices, leaveReview, ownLeave, payroll, assessments, notices];
  const refreshing = sections.some((section) => section.status === "loading");
  const refreshOverview = () => {
    if (plan.invoices) invoices.reload();
    if (plan.leaveReview) leaveReview.reload();
    if (plan.ownLeave) ownLeave.reload();
    if (plan.payrollApproval) payroll.reload();
    if (plan.draftAssessments) assessments.reload();
    if (noticesWanted) notices.reload();
  };
  const hasRemoteSections = plan.invoices || plan.leaveReview || plan.ownLeave || plan.payrollApproval || plan.draftAssessments || noticesWanted;

  const totals = useMemo(() => summariseInvoices(invoices.data ?? [], today), [invoices.data, today]);
  const overdueList = useMemo(() => overdueInvoices(invoices.data ?? [], today, 5), [invoices.data, today]);
  const studentById = useMemo(() => new Map(students.map((student) => [student.id, student])), [students]);
  const emptyClasses = useMemo(() => plan.emptyClasses ? classesWithoutStudents(classes, enrolments, activeYear?.id) : null, [plan.emptyClasses, classes, enrolments, activeYear?.id]);
  const activeStudentCount = useMemo(() => students.filter((student) => student.status === "active").length, [students]);

  // ---- Needs attention: each source reports loading / error / items independently ----
  const attention: { key: string; status: Section<unknown>["status"]; error: string; reload: () => void; items: AttentionItem[]; label: string; ownCard?: boolean }[] = [];
  if (plan.leaveReview) {
    const pending = (leaveReview.data ?? []).filter((row) => row.request_status === "pending").length;
    attention.push({ key: "leave", label: "Staff leave", status: leaveReview.status, error: leaveReview.error, reload: leaveReview.reload, items: pending ? [{ key: "leave", label: plural(pending, "leave request") + " awaiting review", detail: "Review and approve or decline in Staff.", page: "Staff", tone: "warn" }] : [] });
  }
  if (plan.payrollApproval) {
    const drafts = (payroll.data ?? []).filter((run) => run.status === "draft").length;
    attention.push({ key: "payroll", label: "Payroll", status: payroll.status, error: payroll.error, reload: payroll.reload, items: drafts ? [{ key: "payroll", label: plural(drafts, "payroll run") + " awaiting approval", detail: "You have approval authority for payroll.", page: "Payroll", tone: "warn" }] : [] });
  }
  if (plan.draftAssessments) {
    const drafts = (assessments.data ?? []).filter((item) => item.assessment_status === "draft").length;
    attention.push({ key: "assessments", label: "Assessments", status: assessments.status, error: assessments.error, reload: assessments.reload, items: drafts ? [{ key: "assessments", label: plural(drafts, "draft assessment") + " not yet published", detail: "Review marks and publish results in Assessments.", page: "Assessments", tone: "info" }] : [] });
  }
  if (plan.invoices) {
    const items = totals.filter((row) => row.overdueCount > 0).map((row): AttentionItem => ({ key: `overdue-${row.currency}`, label: `${plural(row.overdueCount, "overdue invoice")} (${row.currency})`, detail: `${money(row.overdueAmount, row.currency)} overdue`, page: "Finance", tone: "warn" }));
    attention.push({ key: "invoices", label: "Fees", ownCard: true, status: invoices.status, error: invoices.error, reload: invoices.reload, items });
  }
  if (plan.draftNotices) {
    const drafts = (notices.data ?? []).filter((notice) => notice.notice_status === "draft").length;
    attention.push({ key: "notices", label: "Notices", ownCard: plan.latestNotices, status: notices.status, error: notices.error, reload: notices.reload, items: drafts ? [{ key: "notices", label: plural(drafts, "draft notice") + " not yet published", detail: "Finish and publish in Notices.", page: "Notices", tone: "info" }] : [] });
  }
  const attentionLoading = attention.some((source) => source.status === "loading" || source.status === "idle");
  const attentionFailed = attention.filter((source) => source.status === "error");
  const attentionItems = attention.flatMap((source) => source.items);
  const allClear = attention.length > 0 && !attentionLoading && attentionFailed.length === 0 && attentionItems.length === 0;

  // ---- Quick actions (permission-gated; navigation ones also require the destination page) ----
  const actions: { key: string; label: string; icon: ReactElement; run: () => void }[] = [];
  if (plan.actions.registerStudent && onRegisterStudent) actions.push({ key: "student", label: "Register student", icon: <Plus size={16} />, run: onRegisterStudent });
  if (plan.actions.recordAttendance && can("Attendance")) actions.push({ key: "attendance", label: "Record attendance", icon: <ClipboardCheck size={16} />, run: () => onNavigate("Attendance") });
  if (plan.actions.enterMarks && can("Assessments")) actions.push({ key: "marks", label: "Enter marks", icon: <PenLine size={16} />, run: () => onNavigate("Assessments") });
  if (plan.actions.createInvoice && can("Finance")) actions.push({ key: "invoice", label: "Create invoice", icon: <ReceiptText size={16} />, run: () => onNavigate("Finance") });
  if (plan.actions.recordPayment && can("Finance")) actions.push({ key: "payment", label: "Record payment", icon: <Wallet size={16} />, run: () => onNavigate("Finance") });
  if (plan.actions.postNotice && can("Notices")) actions.push({ key: "notice", label: "Post notice", icon: <Megaphone size={16} />, run: () => onNavigate("Notices") });
  if (plan.actions.inviteMember && can("People & access")) actions.push({ key: "invite", label: "Invite member", icon: <UserPlus size={16} />, run: () => onNavigate("People & access") });

  const figures: { key: string; label: string; value: string; icon: ReactElement }[] = [];
  if (plan.activeStudents) figures.push({ key: "students", label: "Active students", value: String(activeStudentCount), icon: <Users size={18} /> });
  if (emptyClasses) figures.push({ key: "empty", label: "Classes with no students", value: String(emptyClasses.length), icon: <Layers3 size={18} /> });

  const latestNotices = useMemo(() => (notices.data ?? []).filter((notice) => notice.notice_status === "published")
    .sort((a, b) => String(b.published_at ?? b.created_at).localeCompare(String(a.published_at ?? a.created_at))).slice(0, 3), [notices.data]);
  const recentStudents = students.slice(0, 5);
  const links = availablePages.filter((page) => page !== "Overview" && page !== "Invitations");
  const showPeriod = years.length > 0 || terms.length > 0;

  return <div className="ov" data-testid="overview-dashboard">
    {hasRemoteSections && <div className="ov-refresh">
      <button type="button" onClick={refreshOverview} disabled={refreshing} aria-label="Refresh overview sections">
        <RefreshCw size={15} aria-hidden="true" /> {refreshing ? "Refreshing…" : "Refresh overview"}
      </button>
    </div>}
    {showPeriod && <section className="ov-period" aria-label="Academic period">
      <CalendarDays size={17} aria-hidden="true" />
      <span><strong>{activeYear ? activeYear.name : "No active academic year"}</strong>{activeYear && <> · {activeTerm ? `${activeTerm.name} (${shortDate(activeTerm.starts_on)} – ${shortDate(activeTerm.ends_on)})` : "No active term"}</>}</span>
    </section>}

    <div className="ov-layout">
      <div className="ov-col ov-col-main">
        {attention.length > 0 && <section className="workspace-card ov-card ov-o1" aria-labelledby="ov-attention-title">
          <div className="workspace-card-heading"><div><h2 id="ov-attention-title">Needs attention</h2><p>Open items you can act on</p></div></div>
          {attentionLoading && attentionItems.length === 0 && attentionFailed.length === 0 ? <Skeleton rows={2} /> : null}
          {attentionItems.length > 0 && <ul className="ov-attention-list">{attentionItems.map((item) => <li key={item.key}>
            <button type="button" className={`ov-attention ov-${item.tone}`} onClick={() => onNavigate(item.page, item.key === "leave" ? "leave" : undefined)} disabled={!can(item.page)}>
              <span className="ov-attention-icon"><AlertTriangle size={17} aria-hidden="true" /></span>
              <span className="ov-attention-text"><strong>{item.label}</strong><small>{item.detail}</small></span>
              <ArrowRight size={16} aria-hidden="true" />
            </button></li>)}</ul>}
          {attentionFailed.map((source) => source.ownCard
            ? <p key={source.key} className="ov-warnline" role="status">{source.label} could not be checked. See the section below.</p>
            : <SectionError key={source.key} message={`${source.label}: ${source.error}`} onRetry={source.reload} />)}
          {allClear && <div className="ov-clear"><CheckCircle2 size={18} aria-hidden="true" /><span>Nothing needs your attention right now.</span></div>}
        </section>}

        {plan.financeSummary && <section className="workspace-card ov-card ov-o4" aria-labelledby="ov-fees-title">
          <div className="workspace-card-heading"><div><h2 id="ov-fees-title">Fees</h2><p>Totals are shown separately for each currency</p></div>{can("Finance") && <button type="button" onClick={() => onNavigate("Finance")}>Open Finance</button>}</div>
          {invoices.status === "loading" || invoices.status === "idle" ? <Skeleton rows={3} />
            : invoices.status === "error" ? <SectionError message={invoices.error} onRetry={invoices.reload} />
            : totals.length === 0 ? <div className="ov-empty">No invoices have been issued yet.{plan.actions.createInvoice && can("Finance") && <button type="button" className="workspace-inline-action" onClick={() => onNavigate("Finance")}><Plus size={15} /> Open finance</button>}</div>
            : <>
              {totals.map((row) => <div className="ov-currency" key={row.currency} role="group" aria-label={`${row.currency} totals`}>
                <h3>{row.currency}</h3>
                <dl>
                  <div><dt>Invoiced</dt><dd>{money(row.invoiced, row.currency)}</dd></div>
                  <div><dt>Paid</dt><dd>{money(row.paid, row.currency)}</dd></div>
                  <div><dt>Outstanding</dt><dd>{money(row.outstanding, row.currency)}</dd></div>
                  <div className={row.overdueCount ? "ov-bad" : ""}><dt>Overdue</dt><dd>{row.overdueCount ? `${plural(row.overdueCount, "invoice")} · ${money(row.overdueAmount, row.currency)}` : "None"}</dd></div>
                </dl>
              </div>)}
              {overdueList.length > 0 && <div className="ov-overdue"><h3>Oldest overdue invoices</h3>
                <ul>{overdueList.map((invoice) => <li key={invoice.invoice_id}>
                  <button type="button" onClick={() => onNavigate("Finance")} disabled={!can("Finance")}>
                    <span><strong>{invoice.invoice_number}</strong><small>{studentById.get(invoice.student_id) ? studentLabel(studentById.get(invoice.student_id) as Student) : "Student record"} · due {shortDate(invoice.due_date)}</small></span>
                    <b>{money(invoice.outstanding_balance, invoice.currency_code)}</b>
                  </button></li>)}</ul>
              </div>}
            </>}
        </section>}

        {plan.ownLeave && <section className="workspace-card ov-card ov-o4" aria-labelledby="ov-leave-title">
          <div className="workspace-card-heading"><div><h2 id="ov-leave-title">Your leave requests</h2><p>Only your own requests</p></div>{can("Staff") && <button type="button" onClick={() => onNavigate("Staff")}>Open Staff</button>}</div>
          {ownLeave.status === "loading" || ownLeave.status === "idle" ? <Skeleton rows={2} />
            : ownLeave.status === "error" ? <SectionError message={ownLeave.error} onRetry={ownLeave.reload} />
            : (ownLeave.data ?? []).length === 0 ? <div className="ov-empty">You have not submitted any leave requests.</div>
            : <ul className="ov-rows">{[...(ownLeave.data ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 3).map((request) => <li key={request.request_id}>
              <span><strong className="ov-cap">{request.leave_type.replaceAll("_", " ")}</strong><small>{shortDate(request.start_date)} – {shortDate(request.end_date)}</small></span>
              <span className={`record-status status-${request.request_status === "approved" ? "active" : request.request_status === "pending" ? "planned" : "inactive"}`}>{request.request_status}</span>
            </li>)}</ul>}
        </section>}

        {plan.showAssignmentNote && <section className="workspace-card ov-card ov-o4 ov-note" aria-label="About class assignments">
          <p>Class and subject assignments are not recorded per teacher in EduManager yet, so your dashboard shows school-wide shortcuts instead of a personal class list.</p>
        </section>}

        {plan.recentStudents && <section className="workspace-card ov-card ov-o5" aria-labelledby="ov-recent-title">
          <div className="workspace-card-heading"><div><h2 id="ov-recent-title">Recent students</h2><p>Latest student registrations</p></div>{can("Students") && <button type="button" onClick={() => onNavigate("Students")}>View all</button>}</div>
          {recentStudents.length === 0
            ? <div className="ov-empty">No students registered yet.{plan.actions.registerStudent && onRegisterStudent && <button type="button" className="workspace-inline-action" onClick={onRegisterStudent}><Plus size={15} /> Register student</button>}</div>
            : <>
              <div className="workspace-table-wrap ov-table"><table><thead><tr><th>STUDENT</th><th>STUDENT ID</th><th>ADMISSION NO.</th><th>STATUS</th></tr></thead><tbody>{recentStudents.map((student) => <tr key={student.id}><td><button type="button" className="workspace-student-link" onClick={() => onOpenStudent(student.id)}>{studentLabel(student)}</button></td><td>{student.student_id_number}</td><td>{student.admission_number}</td><td><span className={`record-status status-${student.status}`}>{student.status}</span></td></tr>)}</tbody></table></div>
              <ul className="ov-student-cards">{recentStudents.map((student) => <li key={student.id}>
                <button type="button" onClick={() => onOpenStudent(student.id)}>
                  <span><strong>{studentLabel(student)}</strong><small>{student.student_id_number} · {student.admission_number}</small></span>
                  <span className={`record-status status-${student.status}`}>{student.status}</span>
                </button></li>)}</ul>
            </>}
        </section>}
      </div>

      <div className="ov-col ov-col-side">
        {figures.length > 0 && <section className="ov-figures ov-o2" aria-label="Key figures">
          {figures.map((figure) => <article key={figure.key}><span className="ov-figure-icon">{figure.icon}</span><div><strong>{figure.value}</strong><small>{figure.label}</small></div></article>)}
        </section>}

        {actions.length > 0 && <section className="workspace-card ov-card ov-o3" aria-labelledby="ov-actions-title">
          <div className="workspace-card-heading"><div><h2 id="ov-actions-title">Quick actions</h2></div></div>
          <div className="ov-actions">{actions.map((action) => <button key={action.key} type="button" onClick={action.run}>{action.icon}<span>{action.label}</span></button>)}</div>
        </section>}

        {plan.latestNotices && <section className="workspace-card ov-card ov-o6" aria-labelledby="ov-notices-title">
          <div className="workspace-card-heading"><div><h2 id="ov-notices-title">Latest notices</h2></div>{can("Notices") && <button type="button" onClick={() => onNavigate("Notices")}>View all</button>}</div>
          {notices.status === "loading" || notices.status === "idle" ? <Skeleton rows={2} />
            : notices.status === "error" ? <SectionError message={notices.error} onRetry={notices.reload} />
            : latestNotices.length === 0 ? <div className="ov-empty">No published notices yet.{plan.actions.postNotice && can("Notices") && <button type="button" className="workspace-inline-action" onClick={() => onNavigate("Notices")}><Plus size={15} /> Go to notices</button>}</div>
            : <ul className="ov-rows">{latestNotices.map((notice) => <li key={notice.notice_id}><span><strong>{notice.title}</strong><small>{shortDate(notice.published_at ?? notice.created_at)}</small></span><span className="ov-chip">{notice.category}</span></li>)}</ul>}
        </section>}

        {links.length > 0 && <section className="workspace-card ov-card ov-o7" aria-labelledby="ov-links-title">
          <div className="workspace-card-heading"><div><h2 id="ov-links-title">Go to</h2></div></div>
          <div className="ov-links">{links.map((page) => <button key={page} type="button" onClick={() => onNavigate(page)}>{page}</button>)}</div>
        </section>}
      </div>
    </div>
  </div>;
}
