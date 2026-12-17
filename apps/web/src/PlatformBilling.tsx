import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import { RefreshCw, ShieldCheck, ReceiptText, Plus, CheckCircle2 } from "lucide-react";
import {
  ADD_ON_PRICES, ANNUAL_DISCOUNT_PERCENT, BRACKETS, CURRENCY, PLAN_CODES, PLAN_NAMES, PLAN_OWN_FEATURES, PRICED_BRACKETS, TERM_PRICES,
  activeVersionFor, addOnIncluded, allPlanFeatures, annualFromTerm, billingSummary, bracketForStudents, buildQuote, catalogueSetupSteps,
  cyclePrice, entitlementLabels, formatMwk, includedPlan, isOverdue, plainStatus, schoolsWithoutSubscription, subscriptionsNeedingInvoice,
} from "./billingCatalogue";
import type { BillingCycle, PlanCode, SetupStep } from "./billingCatalogue";
import "./platform-billing.css";

/*
 * Platform billing = what schools pay Tambala Technologies for using EduManager.
 * It is separate from the school's own fee management (what parents owe a school) and never touches those ledgers.
 */

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");

type PlanVersion = {
  id: string; version: number; currency: string; amount: number | null;
  billingInterval: string; entitlements: Record<string, unknown>; limits: Record<string, unknown>;
  status: string; effectiveFrom?: string | null;
};
type Plan = { id: string; code: string; name: string; description: string | null; status: string; versions: PlanVersion[] };
type PlatformSubscription = {
  id: string; status: string; periodStart: string | null; periodEnd: string | null;
  planName: string; planCode: string; currency: string; amount: number | null; billingInterval: string;
};
type SchoolSummary = { schoolId: string; schoolName: string; schoolNumber: string | null; schoolStatus: string; subscription: PlatformSubscription | null };
type SchoolInvoice = {
  id: string; invoiceNumber: string; status: string; currency: string;
  subtotal: number; taxAmount: number; total: number; issuedAt: string | null; dueAt: string | null; paidAt: string | null;
};
type PlatformInvoice = {
  id: string; invoiceNumber: string; schoolId: string; schoolName: string;
  subscriptionId: string; status: string; currency: string;
  subtotal: number; taxAmount: number; total: number; paidTotal: number; outstanding: number;
  issuedAt: string | null; dueAt: string | null; billingPeriodStart: string | null; billingPeriodEnd: string | null;
  payments: { id: string; amount: number; currency: string; status: string; reference: string | null; receivedAt: string | null; method: string }[];
};
type SchoolSubscription = {
  id: string; status: string; startsAt: string; currentPeriodStart: string | null; currentPeriodEnd: string | null;
  graceUntil: string | null; cancelAtPeriodEnd: boolean;
  plan: { code: string; name: string; currency: string; amount: number | null; billingInterval: string; entitlements: Record<string, unknown>; limits: Record<string, unknown> };
};
type SchoolSubscriptionData = { subscription: SchoolSubscription | null; invoices: SchoolInvoice[] };
type Tab = "overview" | "schools" | "invoices" | "packages";
type Run = (task: () => Promise<string | void>, fallbackError: string) => Promise<boolean>;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function formatDate(value: string | null | undefined): string {
  if (!value) return "Not set";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not set" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
}
function formatAmount(amount: number | null, currency: string): string {
  if (amount === null || !Number.isFinite(amount)) return "Price not configured";
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount); }
  catch { return `${currency} ${amount.toFixed(2)}`; }
}
function intervalLabel(interval: string): string {
  return interval === "termly" ? "per term" : interval === "annual" ? "per year" : interval === "monthly" ? "per month" : interval;
}
/** A calendar date picked by the user, as the start (00:00) or end (23:59:59) of that local day. */
function dayBoundary(value: string, end: boolean): Date { return new Date(`${value}T${end ? "23:59:59" : "00:00:00"}`); }

async function request<T>(path: string, accessToken: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = record(payload) && typeof payload.message === "string" ? payload.message : "The billing request could not be completed.";
    throw new Error(message);
  }
  if (!record(payload) || !("data" in payload)) throw new Error("The billing service returned an unexpected response.");
  return payload.data as T;
}

function StatusPill({ status }: { status: string }) {
  return <span className={`platform-billing-status status-${status}`}>{plainStatus(status)}</span>;
}
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="pb-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

export default function PlatformBilling({ schoolId, accessToken, mode }: {
  schoolId?: string; accessToken: string; mode: "school" | "platform";
}) {
  const [schoolData, setSchoolData] = useState<SchoolSubscriptionData | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [schools, setSchools] = useState<SchoolSummary[]>([]);
  const [invoices, setInvoices] = useState<PlatformInvoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [tab, setTab] = useState<Tab>("overview");
  const [focusSchool, setFocusSchool] = useState("");
  const loadGeneration = useRef(0);

  const load = useCallback(async () => {
    const generation = ++loadGeneration.current;
    setLoading(true); setError("");
    if (mode === "school") setSchoolData(null);
    else { setPlans([]); setSchools([]); setInvoices([]); }
    try {
      if (mode === "school") {
        if (!schoolId) throw new Error("Select a school to view its subscription.");
        const result = await request<SchoolSubscriptionData>(`/api/v1/schools/${encodeURIComponent(schoolId)}/subscription`, accessToken);
        if (generation === loadGeneration.current) setSchoolData(result);
      } else {
        const [planRows, schoolRows, invoiceRows] = await Promise.all([
          request<Plan[]>("/api/v1/platform/subscription-plans", accessToken),
          request<SchoolSummary[]>("/api/v1/platform/subscriptions", accessToken),
          request<PlatformInvoice[]>("/api/v1/platform/subscription-invoices", accessToken),
        ]);
        if (generation === loadGeneration.current) {
          setPlans(Array.isArray(planRows) ? planRows : []);
          setSchools(Array.isArray(schoolRows) ? schoolRows : []);
          setInvoices(Array.isArray(invoiceRows) ? invoiceRows : []);
        }
      }
    } catch (reason) {
      if (generation === loadGeneration.current) setError(reason instanceof Error ? reason.message : "Unable to load subscription information.");
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  }, [mode, schoolId, accessToken]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  /** Runs one billing action with shared saving, error and notice handling. Returns true on success. */
  const run: Run = useCallback(async (task, fallbackError) => {
    setSaving(true); setError(""); setNotice("");
    try {
      const message = await task();
      if (message) setNotice(message);
      setRefreshKey((value) => value + 1);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : fallbackError);
      return false;
    } finally { setSaving(false); }
  }, []);

  if (loading) return <section className="workspace-card platform-billing-state"><span className="workspace-eyebrow">SUBSCRIPTION</span><p>Loading subscription information…</p></section>;

  if (mode === "school") return <SchoolSubscriptionView data={schoolData} error={error} onRefresh={() => setRefreshKey((v) => v + 1)} />;

  return <PlatformView
    tab={tab} setTab={setTab} plans={plans} schools={schools} invoices={invoices} accessToken={accessToken}
    error={error} notice={notice} saving={saving} run={run} focusSchool={focusSchool} setFocusSchool={setFocusSchool}
    onRefresh={() => setRefreshKey((v) => v + 1)}
  />;
}

/* ───────────────────────────── School owner / admin: read-only ───────────────────────────── */

function SchoolSubscriptionView({ data, error, onRefresh }: { data: SchoolSubscriptionData | null; error: string; onRefresh: () => void }) {
  const subscription = data?.subscription ?? null;
  const features = subscription
    ? (() => {
      const labels = entitlementLabels(subscription.plan.entitlements);
      const code = subscription.plan.code as PlanCode;
      return labels.length || !PLAN_CODES.includes(code) ? labels : allPlanFeatures(code);
    })()
    : [];
  const attention: Record<string, string> = {
    past_due: "A payment is overdue. Please contact Tambala Technologies to keep your plan active.",
    grace: "Your plan is in a grace period. Please settle your invoice before it ends.",
    suspended: "Your plan is suspended. Your school's data is safe. Contact Tambala Technologies to restore access.",
    expired: "Your plan has expired. Contact Tambala Technologies to renew it.",
    cancelled: "Your plan was cancelled. Your school's data is kept. Contact Tambala Technologies to resume.",
  };
  return <div className="platform-billing-stack">
    {error && <p className="platform-billing-alert" role="alert">{error}</p>}
    <section className="workspace-card platform-billing-card">
      <div className="workspace-card-heading">
        <div><span className="workspace-eyebrow">YOUR EDUMANAGER PLAN</span><h2>Subscription</h2><p>What your school pays Tambala Technologies to use EduManager. It is separate from the school fees parents pay your school.</p></div>
        <button className="workspace-secondary" type="button" onClick={onRefresh}><RefreshCw size={14} /> Refresh</button>
      </div>
      {subscription ? <>
        {attention[subscription.status] && <p className="platform-billing-alert" role="status">{attention[subscription.status]}</p>}
        <div className="pb-plan-head">
          <div><strong className="pb-plan-name">{subscription.plan.name}</strong><span className="pb-muted">{formatAmount(subscription.plan.amount, subscription.plan.currency)} {intervalLabel(subscription.plan.billingInterval)}</span></div>
          <StatusPill status={subscription.status} />
        </div>
        <div className="platform-billing-facts">
          <div><small>Current period</small><strong>{formatDate(subscription.currentPeriodStart)} – {formatDate(subscription.currentPeriodEnd)}</strong></div>
          <div><small>Next renewal</small><strong>{subscription.cancelAtPeriodEnd ? "Ends " : ""}{formatDate(subscription.currentPeriodEnd)}</strong></div>
          {subscription.graceUntil && <div><small>Grace period ends</small><strong>{formatDate(subscription.graceUntil)}</strong></div>}
        </div>
        {features.length > 0 && <div className="pb-included"><h3>What is included</h3><ul>{features.map((feature) => <li key={feature}><CheckCircle2 size={15} aria-hidden="true" />{feature}</li>)}</ul></div>}
        <p className="platform-billing-muted">Plans and prices are managed by Tambala Technologies. Contact them for plan changes, add-ons or billing questions. Your school keeps its data when a plan changes.</p>
      </> : <div className="platform-billing-empty"><ShieldCheck size={24} /><strong>No plan assigned yet</strong><p>Your school does not have an EduManager subscription record yet. Contact Tambala Technologies to get set up.</p></div>}
    </section>
    <section className="workspace-card platform-billing-card">
      <div className="workspace-card-heading"><div><h2>Invoices from Tambala Technologies</h2><p>Invoices for EduManager platform access.</p></div></div>
      {data?.invoices.length ? <>
        <div className="pb-table-wrap pb-desktop-only"><table className="platform-billing-table"><thead><tr><th scope="col">Invoice</th><th scope="col">Issued</th><th scope="col">Due</th><th scope="col">Total</th><th scope="col">Status</th></tr></thead>
          <tbody>{data.invoices.map((invoice) => <tr key={invoice.id}><td><strong>{invoice.invoiceNumber}</strong></td><td>{formatDate(invoice.issuedAt)}</td><td>{formatDate(invoice.dueAt)}</td><td>{formatAmount(invoice.total, invoice.currency)}</td><td><StatusPill status={invoice.status} /></td></tr>)}</tbody></table></div>
        <div className="pb-cards pb-mobile-only">{data.invoices.map((invoice) => <article key={invoice.id} className="pb-row-card">
          <div><strong>{invoice.invoiceNumber}</strong><span className="pb-muted">Due {formatDate(invoice.dueAt)}</span></div>
          <div className="pb-row-end"><strong>{formatAmount(invoice.total, invoice.currency)}</strong><StatusPill status={invoice.status} /></div>
        </article>)}</div>
      </> : <div className="platform-billing-empty"><ReceiptText size={22} /><strong>No invoices yet</strong><p>Invoices from Tambala Technologies will appear here.</p></div>}
    </section>
  </div>;
}

/* ───────────────────────────── Founder: Platform billing ───────────────────────────── */

type PlatformViewProps = {
  tab: Tab; setTab: (tab: Tab) => void; plans: Plan[]; schools: SchoolSummary[]; invoices: PlatformInvoice[]; accessToken: string;
  error: string; notice: string; saving: boolean; run: Run; focusSchool: string; setFocusSchool: (id: string) => void; onRefresh: () => void;
};
const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" }, { id: "schools", label: "Schools" },
  { id: "invoices", label: "Invoices" }, { id: "packages", label: "Packages & pricing" },
];

function PlatformView(props: PlatformViewProps) {
  const { tab, setTab, error, notice, onRefresh } = props;
  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    const index = TABS.findIndex((item) => item.id === tab);
    const next = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const target = TABS[(next + TABS.length) % TABS.length]!;
    setTab(target.id);
    document.getElementById(`pb-tab-${target.id}`)?.focus();
  }
  return <div className="platform-billing-stack">
    <section className="workspace-card platform-billing-card pb-intro">
      <div className="workspace-card-heading">
        <div><span className="workspace-eyebrow">TAMBALA ADMINISTRATION</span><h2>Platform billing</h2>
          <p>What schools pay Tambala Technologies for EduManager. School fees owed by parents are managed inside each school and are never changed here.</p></div>
        <button className="workspace-secondary" type="button" onClick={onRefresh}><RefreshCw size={14} /> Refresh</button>
      </div>
      <div className="pb-tabs" role="tablist" aria-label="Platform billing sections" onKeyDown={onKey}>
        {TABS.map((item) => <button key={item.id} id={`pb-tab-${item.id}`} role="tab" type="button" aria-selected={tab === item.id} aria-controls={`pb-panel-${item.id}`}
          tabIndex={tab === item.id ? 0 : -1} className={tab === item.id ? "is-active" : ""} onClick={() => setTab(item.id)}>{item.label}</button>)}
      </div>
    </section>
    {error && <p className="platform-billing-alert" role="alert">{error}</p>}
    {notice && <p className="platform-billing-notice" role="status"><CheckCircle2 size={16} />{notice}</p>}
    <div id={`pb-panel-${tab}`} role="tabpanel" aria-labelledby={`pb-tab-${tab}`} className="pb-panel">
      {tab === "overview" && <OverviewTab {...props} />}
      {tab === "schools" && <SchoolsTab {...props} />}
      {tab === "invoices" && <InvoicesTab {...props} />}
      {tab === "packages" && <PackagesTab {...props} />}
    </div>
  </div>;
}

function OverviewTab({ schools, invoices, setTab, setFocusSchool }: PlatformViewProps) {
  const now = Date.now();
  const summary = useMemo(() => billingSummary(invoices, now), [invoices, now]);
  const unassigned = schoolsWithoutSubscription(schools);
  const needInvoice = subscriptionsNeedingInvoice(schools, invoices);
  const overdue = invoices.filter((invoice) => isOverdue(invoice, now));
  const active = schools.filter((school) => school.subscription?.status === "active").length;
  const nothing = !unassigned.length && !needInvoice.length && !overdue.length;
  const open = (id: string, target: Tab) => { setFocusSchool(id); setTab(target); };
  return <>
    <section className="pb-tiles" aria-label="Billing summary">
      <div><small>Active subscriptions</small><strong>{active}</strong><span>of {schools.length} schools</span></div>
      <div><small>Schools without a plan</small><strong>{unassigned.length}</strong><span>need setting up</span></div>
      <div><small>Outstanding</small>{summary.outstanding.length
        ? summary.outstanding.map((item) => <strong key={item.currency}>{formatAmount(item.amount, item.currency)}</strong>)
        : <strong>Nothing owed</strong>}<span>across issued invoices</span></div>
      <div><small>Overdue invoices</small><strong>{summary.overdue}</strong><span>past their due date</span></div>
    </section>
    <section className="workspace-card platform-billing-card">
      <div className="workspace-card-heading"><div><h2>Needs attention</h2><p>The next things to do, most important first.</p></div></div>
      {nothing ? <div className="platform-billing-empty"><CheckCircle2 size={22} /><strong>All up to date</strong><p>Every school has a plan, every active subscription has an invoice for its current period, and nothing is overdue.</p></div>
        : <ul className="pb-attention">
          {overdue.map((invoice) => <li key={`o-${invoice.id}`}><div><strong>{invoice.schoolName}</strong><span>Invoice {invoice.invoiceNumber} is overdue: {formatAmount(invoice.outstanding, invoice.currency)} outstanding</span></div>
            <button type="button" className="workspace-secondary" onClick={() => setTab("invoices")}>View invoice</button></li>)}
          {needInvoice.map((school) => <li key={`i-${school.schoolId}`}><div><strong>{school.schoolName}</strong><span>No invoice yet for the current period ({school.subscription?.planName})</span></div>
            <button type="button" className="workspace-secondary" onClick={() => open(school.schoolId, "schools")}>Issue invoice</button></li>)}
          {unassigned.map((school) => <li key={`u-${school.schoolId}`}><div><strong>{school.schoolName}</strong><span>No plan assigned yet</span></div>
            <button type="button" className="workspace-secondary" onClick={() => open(school.schoolId, "schools")}>Assign plan</button></li>)}
        </ul>}
    </section>
  </>;
}

function SchoolsTab({ schools, plans, invoices, run, saving, accessToken, focusSchool, setFocusSchool, setTab }: PlatformViewProps) {
  const [query, setQuery] = useState("");
  const filtered = schools.filter((school) => `${school.schoolName} ${school.schoolNumber ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="workspace-card platform-billing-card">
    <div className="workspace-card-heading"><div><h2>Schools</h2><p>Choose a school to assign a plan or issue an invoice.</p></div></div>
    <Field label="Search schools"><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="School name or number" /></Field>
    {filtered.length === 0 ? <div className="platform-billing-empty"><strong>{schools.length ? "No schools match" : "No schools listed"}</strong></div>
      : <ul className="pb-school-list">{filtered.map((school) => {
        const open = focusSchool === school.schoolId;
        const sub = school.subscription;
        return <li key={school.schoolId} className={open ? "is-open" : ""}>
          <button type="button" className="pb-school-row" aria-expanded={open} onClick={() => setFocusSchool(open ? "" : school.schoolId)}>
            <span className="pb-school-main"><strong>{school.schoolName}</strong><small>{school.schoolNumber || "No school number"} · {plainStatus(school.schoolStatus)}</small></span>
            <span className="pb-school-plan">{sub ? <><strong>{sub.planName}</strong><small>{formatAmount(sub.amount, sub.currency)} {intervalLabel(sub.billingInterval)}</small></> : <small>No plan</small>}</span>
            {sub ? <StatusPill status={sub.status} /> : <span className="platform-billing-status">Not set up</span>}
          </button>
          {open && <div className="pb-school-panel">
            {sub ? <ActiveSchoolPanel school={school} invoices={invoices} run={run} saving={saving} accessToken={accessToken} setTab={setTab} />
              : <AssignForm school={school} plans={plans} run={run} saving={saving} accessToken={accessToken} setTab={setTab} />}
          </div>}
        </li>;
      })}</ul>}
  </section>;
}

function AssignForm({ school, plans, run, saving, accessToken, setTab }: { school: SchoolSummary; plans: Plan[]; run: Run; saving: boolean; accessToken: string; setTab: (tab: Tab) => void }) {
  const [plan, setPlan] = useState<PlanCode>("standard");
  const [students, setStudents] = useState("");
  const [cycle, setCycle] = useState<BillingCycle>("termly");
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [customVersionId, setCustomVersionId] = useState("");
  const [reason, setReason] = useState("");
  const count = Number(students);
  const bracket = students ? bracketForStudents(count) : null;
  const custom = bracket?.id === "over1000";
  const price = bracket && !custom ? cyclePrice(plan, count, cycle) : null;
  const catalogueVersion = bracket && !custom ? activeVersionFor(plans, plan, count, cycle) : null;
  const customVersions = plans.flatMap((item) => item.versions.filter((v) => v.status === "active" && v.amount !== null).map((v) => ({ plan: item, version: v })));
  const chosenCustom = customVersions.find((item) => item.version.id === customVersionId);
  const versionId = custom ? customVersionId : catalogueVersion?.id ?? "";
  const dates = periodStart && periodEnd ? { start: dayBoundary(periodStart, false), end: dayBoundary(periodEnd, true) } : null;
  const datesOk = !!dates && dates.end > dates.start;
  const ready = !!versionId && datesOk && reason.trim().length >= 3;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || !dates) return;
    void run(async () => {
      const result = await request<{ subscriptionId: string }>("/api/v1/platform/subscriptions/assign", accessToken, {
        method: "POST",
        body: JSON.stringify({
          requestId: crypto.randomUUID(), schoolId: school.schoolId, planVersionId: versionId,
          startsAt: dates.start.toISOString(), periodStart: dates.start.toISOString(), periodEnd: dates.end.toISOString(), reason: reason.trim(),
        }),
      });
      return `Plan assigned to ${school.schoolName}. Reference: ${result.subscriptionId}. No invoice has been issued yet.`;
    }, "Subscription assignment failed.");
  }

  return <form className="pb-form" onSubmit={submit}>
    <h3>Assign a plan to {school.schoolName}</h3>
    <div className="pb-form-grid">
      <Field label="Plan"><select value={plan} onChange={(event) => setPlan(event.target.value as PlanCode)}>{PLAN_CODES.map((code) => <option key={code} value={code}>{PLAN_NAMES[code]}</option>)}</select></Field>
      <Field label="Number of students" hint={bracket ? bracket.label : "Sets the price bracket"}><input type="number" inputMode="numeric" min={1} step={1} value={students} onChange={(event) => setStudents(event.target.value)} required /></Field>
      <Field label="Billing"><select value={cycle} onChange={(event) => setCycle(event.target.value as BillingCycle)}><option value="termly">Per term</option><option value="annual">Annual (3 terms, {ANNUAL_DISCOUNT_PERCENT}% off)</option></select></Field>
    </div>
    {students && !bracket && <p className="platform-billing-alert" role="alert">Enter a whole number of students, 1 or more.</p>}
    {price !== null && <p className="pb-price-line"><strong>{formatMwk(price)}</strong> {cycle === "annual" ? "per year" : "per term"}</p>}
    {price !== null && !catalogueVersion && <p className="platform-billing-alert" role="status">This package is not active in the catalogue yet. <button type="button" className="pb-link" onClick={() => setTab("packages")}>Set up the agreed packages</button> first.</p>}
    {custom && <>
      <p className="platform-billing-notice" role="status">Schools above 1,000 students need a custom quotation. Create or choose the plan version agreed for this school.</p>
      <Field label="Custom plan version"><select value={customVersionId} onChange={(event) => setCustomVersionId(event.target.value)} required>
        <option value="">Choose an active version</option>
        {customVersions.map(({ plan: item, version }) => <option key={version.id} value={version.id}>{item.name} v{version.version} · {formatAmount(version.amount, version.currency)} {intervalLabel(version.billingInterval)}</option>)}
      </select></Field>
    </>}
    <div className="pb-form-grid pb-two">
      <Field label="Billing period starts"><input type="date" value={periodStart} onChange={(event) => setPeriodStart(event.target.value)} required /></Field>
      <Field label="Billing period ends"><input type="date" value={periodEnd} onChange={(event) => setPeriodEnd(event.target.value)} required /></Field>
    </div>
    {dates && !datesOk && <p className="platform-billing-alert" role="alert">The period must end after it starts.</p>}
    <Field label="Reason (kept in the audit trail)"><textarea value={reason} onChange={(event) => setReason(event.target.value)} minLength={3} maxLength={500} rows={2} required /></Field>
    {ready && <p className="pb-confirm">You are about to assign <strong>{custom ? `${chosenCustom?.plan.name ?? "custom"} (custom)` : PLAN_NAMES[plan]}</strong> to <strong>{school.schoolName}</strong> from {formatDate(dates?.start.toISOString())} to {formatDate(dates?.end.toISOString())}. This does not issue an invoice or record a payment.</p>}
    <button className="workspace-primary" type="submit" disabled={saving || !ready}><CheckCircle2 size={15} /> Assign plan</button>
  </form>;
}

function ActiveSchoolPanel({ school, invoices, run, saving, accessToken, setTab }: { school: SchoolSummary; invoices: PlatformInvoice[]; run: Run; saving: boolean; accessToken: string; setTab: (tab: Tab) => void }) {
  const sub = school.subscription!;
  const [dueAt, setDueAt] = useState("");
  const [tax, setTax] = useState("");
  const [reason, setReason] = useState("");
  const mine = invoices.filter((invoice) => invoice.subscriptionId === sub.id);
  const canIssue = sub.status === "active" && !!sub.periodStart && !!sub.periodEnd;
  const taxOk = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(tax);
  const ready = canIssue && !!dueAt && taxOk && reason.trim().length >= 3;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready) return;
    void run(async () => {
      const due = dayBoundary(dueAt, true);
      if (Number.isNaN(due.getTime())) throw new Error("Enter a valid invoice due date.");
      const result = await request<{ invoiceNumber: string }>("/api/v1/platform/subscription-invoices/issue", accessToken, {
        method: "POST",
        body: JSON.stringify({ requestId: crypto.randomUUID(), subscriptionId: sub.id, dueAt: due.toISOString(), taxAmount: tax, reason: reason.trim() }),
      });
      setDueAt(""); setTax(""); setReason("");
      return `Invoice ${result.invoiceNumber} issued.`;
    }, "Invoice issuance failed.");
  }
  return <div className="pb-form">
    <h3>{sub.planName} · {school.schoolName}</h3>
    <div className="platform-billing-facts">
      <div><small>Price</small><strong>{formatAmount(sub.amount, sub.currency)} {intervalLabel(sub.billingInterval)}</strong></div>
      <div><small>Current period</small><strong>{formatDate(sub.periodStart)} – {formatDate(sub.periodEnd)}</strong></div>
      <div><small>Status</small><strong>{plainStatus(sub.status)}</strong></div>
    </div>
    <p className="platform-billing-muted">Plan changes, renewals, cancellation and suspension are not available yet. They need backend support and an approved policy.</p>
    {mine.length > 0 && <div><h3>Invoices</h3><ul className="pb-mini-list">{mine.map((invoice) => <li key={invoice.id}><span>{invoice.invoiceNumber} · {formatDate(invoice.billingPeriodStart)} – {formatDate(invoice.billingPeriodEnd)}</span><span>{formatAmount(invoice.total, invoice.currency)} · {plainStatus(invoice.status)}</span></li>)}</ul>
      <button type="button" className="pb-link" onClick={() => setTab("invoices")}>Go to invoices to record a payment</button></div>}
    {canIssue && <form className="pb-form" onSubmit={submit}>
      <h3>Issue an invoice for the current period</h3>
      <div className="pb-form-grid pb-two">
        <Field label="Due date"><input type="date" value={dueAt} onChange={(event) => setDueAt(event.target.value)} required /></Field>
        <Field label="Tax amount" hint="Enter the approved amount. Use 0 only if no tax applies."><input type="number" inputMode="decimal" min="0" step="0.01" value={tax} onChange={(event) => setTax(event.target.value)} required /></Field>
      </div>
      <Field label="Reason or approval reference (audit trail)"><textarea value={reason} onChange={(event) => setReason(event.target.value)} minLength={3} maxLength={500} rows={2} required /></Field>
      <p className="platform-billing-muted">The invoice bills the plan price only. Add-ons, setup and migration fees cannot be added to an invoice yet.</p>
      <button className="workspace-primary" type="submit" disabled={saving || !ready}><ReceiptText size={15} /> Issue invoice</button>
    </form>}
  </div>;
}

function InvoicesTab({ invoices, run, saving, accessToken }: PlatformViewProps) {
  const [filter, setFilter] = useState<"all" | "outstanding" | "overdue" | "paid">("outstanding");
  const [open, setOpen] = useState("");
  const now = Date.now();
  const shown = invoices.filter((invoice) => {
    if (filter === "all") return true;
    if (filter === "paid") return invoice.status === "paid";
    if (filter === "overdue") return isOverdue(invoice, now);
    return invoice.status !== "void" && invoice.outstanding > 0;
  });
  return <section className="workspace-card platform-billing-card">
    <div className="workspace-card-heading"><div><h2>Platform invoices</h2><p>Invoices issued to schools for EduManager. Payments here are manual records, not verified bank or mobile-money settlements.</p></div></div>
    <Field label="Show"><select value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}>
      <option value="outstanding">Awaiting payment</option><option value="overdue">Overdue</option><option value="paid">Paid</option><option value="all">All invoices</option></select></Field>
    {shown.length === 0 ? <div className="platform-billing-empty"><ReceiptText size={22} /><strong>{invoices.length ? "No invoices in this view" : "No invoices have been issued"}</strong></div>
      : <ul className="pb-school-list">{shown.map((invoice) => {
        const expanded = open === invoice.id;
        const payable = invoice.outstanding > 0 && ["issued", "partially_paid", "overdue"].includes(invoice.status);
        return <li key={invoice.id} className={expanded ? "is-open" : ""}>
          <button type="button" className="pb-school-row" aria-expanded={expanded} onClick={() => setOpen(expanded ? "" : invoice.id)}>
            <span className="pb-school-main"><strong>{invoice.invoiceNumber}</strong><small>{invoice.schoolName} · due {formatDate(invoice.dueAt)}</small></span>
            <span className="pb-school-plan"><strong>{formatAmount(invoice.total, invoice.currency)}</strong><small>{invoice.outstanding > 0 ? `${formatAmount(invoice.outstanding, invoice.currency)} owed` : "Settled"}</small></span>
            <StatusPill status={isOverdue(invoice, now) && invoice.status !== "overdue" ? "overdue" : invoice.status} />
          </button>
          {expanded && <div className="pb-school-panel">
            <div className="platform-billing-facts">
              <div><small>Period</small><strong>{formatDate(invoice.billingPeriodStart)} – {formatDate(invoice.billingPeriodEnd)}</strong></div>
              <div><small>Tax</small><strong>{formatAmount(invoice.taxAmount, invoice.currency)}</strong></div>
              <div><small>Paid so far</small><strong>{formatAmount(invoice.paidTotal, invoice.currency)}</strong></div>
            </div>
            <h3>Payments</h3>
            {invoice.payments.length ? <ul className="pb-mini-list">{invoice.payments.map((payment) => <li key={payment.id}><span>{payment.reference || "No reference"} · {formatDate(payment.receivedAt)}</span><span>{formatAmount(payment.amount, payment.currency)}</span></li>)}</ul> : <p className="platform-billing-muted">No payments recorded yet.</p>}
            {payable && <PaymentForm invoice={invoice} run={run} saving={saving} accessToken={accessToken} />}
          </div>}
        </li>;
      })}</ul>}
  </section>;
}

function PaymentForm({ invoice, run, saving, accessToken }: { invoice: PlatformInvoice; run: Run; saving: boolean; accessToken: string }) {
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [receivedAt, setReceivedAt] = useState("");
  const [reason, setReason] = useState("");
  const amountOk = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(amount) && Number(amount) > 0;
  const overpaid = amountOk && Number(amount) > invoice.outstanding;
  const received = receivedAt ? new Date(receivedAt) : null;
  const dateOk = !!received && !Number.isNaN(received.getTime()) && received.getTime() <= Date.now();
  const ready = amountOk && !overpaid && dateOk && reference.trim().length > 0 && reason.trim().length >= 3;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || !received) return;
    void run(async () => {
      const result = await request<{ invoiceStatus: string; outstanding: number }>(
        `/api/v1/platform/subscription-invoices/${encodeURIComponent(invoice.id)}/payments/confirm`, accessToken, {
          method: "POST",
          body: JSON.stringify({ requestId: crypto.randomUUID(), amount, currency: invoice.currency, paymentReference: reference.trim(), receivedAt: received.toISOString(), reason: reason.trim() }),
        });
      setAmount(""); setReference(""); setReceivedAt(""); setReason("");
      return `Payment recorded. Invoice: ${plainStatus(result.invoiceStatus)}. Still owed: ${formatAmount(result.outstanding, invoice.currency)}. This is a manual record, not independent settlement verification.`;
    }, "Payment confirmation failed.");
  }
  return <form className="pb-form" onSubmit={submit}>
    <h3>Record a payment</h3>
    <p className="platform-billing-muted">Record money you have actually received. Part payments are allowed. Currency: {invoice.currency}.</p>
    <div className="pb-form-grid pb-two">
      <Field label={`Amount received (${invoice.currency})`} hint={`Up to ${formatAmount(invoice.outstanding, invoice.currency)}`}><input type="number" inputMode="decimal" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} required /></Field>
      <Field label="Date and time received"><input type="datetime-local" value={receivedAt} onChange={(event) => setReceivedAt(event.target.value)} required /></Field>
    </div>
    {overpaid && <p className="platform-billing-alert" role="alert">That is more than the amount owed on this invoice.</p>}
    {receivedAt && !dateOk && <p className="platform-billing-alert" role="alert">The received date must be valid and not in the future.</p>}
    <Field label="Payment reference"><input value={reference} onChange={(event) => setReference(event.target.value)} maxLength={160} placeholder="Bank, mobile-money or receipt reference" required /></Field>
    <Field label="Reason (audit trail)"><textarea value={reason} onChange={(event) => setReason(event.target.value)} minLength={3} maxLength={500} rows={2} required /></Field>
    <button className="workspace-primary" type="submit" disabled={saving || !ready}><CheckCircle2 size={15} /> Confirm manual payment</button>
  </form>;
}

/* ───────────────────────────── Packages & pricing ───────────────────────────── */

function PackagesTab({ plans, run, saving, accessToken }: PlatformViewProps) {
  return <>
    <PriceTable />
    <QuoteCalculator />
    <CatalogueSetup plans={plans} run={run} saving={saving} accessToken={accessToken} />
    <AdvancedPlans plans={plans} run={run} saving={saving} accessToken={accessToken} />
  </>;
}

function PriceTable() {
  return <section className="workspace-card platform-billing-card">
    <div className="workspace-card-heading"><div><h2>Packages and prices</h2><p>Price per academic term. The student population sets the bracket.</p></div></div>
    <div className="pb-plan-cards">{PLAN_CODES.map((code) => <article key={code} className="pb-plan-card">
      <h3>{PLAN_NAMES[code]}</h3>
      <p className="pb-muted">{includedPlan(code) ? `Everything in ${PLAN_NAMES[includedPlan(code) as PlanCode]}, plus:` : "Includes:"}</p>
      <ul>{PLAN_OWN_FEATURES[code].map((feature) => <li key={feature}><CheckCircle2 size={15} aria-hidden="true" />{feature}</li>)}</ul>
    </article>)}</div>
    <div className="pb-table-wrap"><table className="platform-billing-table">
      <caption className="pb-sr-only">Price per academic term by student population</caption>
      <thead><tr><th scope="col">Students</th>{PLAN_CODES.map((code) => <th key={code} scope="col">{PLAN_NAMES[code]}</th>)}</tr></thead>
      <tbody>
        {PRICED_BRACKETS.map((bracket) => <tr key={bracket.id}><th scope="row">{bracket.label.replace(" students", "")}</th>{PLAN_CODES.map((code) => <td key={code}>{formatMwk(TERM_PRICES[code][bracket.id as keyof typeof TERM_PRICES.basic])}</td>)}</tr>)}
        <tr><th scope="row">{BRACKETS[3]!.label.replace(" students", "")}</th>{PLAN_CODES.map((code) => <td key={code}>Custom</td>)}</tr>
      </tbody></table></div>
    <ul className="pb-rules">
      <li><strong>Annual billing</strong> is three terms less {ANNUAL_DISCOUNT_PERCENT}% (for example Standard, 201–500: {formatMwk(annualFromTerm(TERM_PRICES.standard["201to500"]))} a year).</li>
      <li><strong>Add-ons</strong> (only charged when selected): Parent portal for Basic {formatMwk(ADD_ON_PRICES.parentPortal)} per term · Mobile-money collection {formatMwk(ADD_ON_PRICES.mobileMoney)} per term, excluding provider charges · Additional campus {formatMwk(ADD_ON_PRICES.campus)} per term per campus · Training {formatMwk(ADD_ON_PRICES.trainingSession)} per session · SMS at provider cost + 20%.</li>
      <li><strong>Quoted separately:</strong> setup and data-migration fees (individual quotations; waivers need approval). SMS and payment-provider charges are always separate. Schools keep their data when they change plan.</li>
    </ul>
  </section>;
}

function QuoteCalculator() {
  const [plan, setPlan] = useState<PlanCode>("standard");
  const [students, setStudents] = useState("");
  const [cycle, setCycle] = useState<BillingCycle>("termly");
  const [parentPortal, setParentPortal] = useState(false);
  const [mobileMoney, setMobileMoney] = useState(false);
  const [campuses, setCampuses] = useState("");
  const [training, setTraining] = useState("");
  const quote = buildQuote({
    plan, students: Number(students), cycle, parentPortal, mobileMoney,
    extraCampuses: Number(campuses) || 0, trainingSessions: Number(training) || 0,
  });
  return <section className="workspace-card platform-billing-card">
    <div className="workspace-card-heading"><div><h2>Price a school</h2><p>An estimate for quoting. It does not create a subscription or invoice.</p></div></div>
    <div className="pb-form">
      <div className="pb-form-grid">
        <Field label="Plan"><select value={plan} onChange={(event) => setPlan(event.target.value as PlanCode)}>{PLAN_CODES.map((code) => <option key={code} value={code}>{PLAN_NAMES[code]}</option>)}</select></Field>
        <Field label="Number of students"><input type="number" inputMode="numeric" min={1} step={1} value={students} onChange={(event) => setStudents(event.target.value)} /></Field>
        <Field label="Billing"><select value={cycle} onChange={(event) => setCycle(event.target.value as BillingCycle)}><option value="termly">Per term</option><option value="annual">Annual</option></select></Field>
      </div>
      <fieldset className="pb-addons"><legend>Optional add-ons</legend>
        <label className="pb-check"><input type="checkbox" checked={parentPortal && !addOnIncluded("parentPortal", plan)} disabled={addOnIncluded("parentPortal", plan)} onChange={(event) => setParentPortal(event.target.checked)} /><span>Parent portal {addOnIncluded("parentPortal", plan) ? "(already included)" : `(${formatMwk(ADD_ON_PRICES.parentPortal)} per term)`}</span></label>
        <label className="pb-check"><input type="checkbox" checked={mobileMoney && !addOnIncluded("mobileMoney", plan)} disabled={addOnIncluded("mobileMoney", plan)} onChange={(event) => setMobileMoney(event.target.checked)} /><span>Mobile-money collection {addOnIncluded("mobileMoney", plan) ? "(already included)" : `(${formatMwk(ADD_ON_PRICES.mobileMoney)} per term, excl. provider charges)`}</span></label>
        <div className="pb-form-grid pb-two">
          <Field label={`Additional campuses (${formatMwk(ADD_ON_PRICES.campus)} per term each)`}><input type="number" inputMode="numeric" min={0} step={1} value={campuses} onChange={(event) => setCampuses(event.target.value)} /></Field>
          <Field label={`Training sessions (${formatMwk(ADD_ON_PRICES.trainingSession)} each)`}><input type="number" inputMode="numeric" min={0} step={1} value={training} onChange={(event) => setTraining(event.target.value)} /></Field>
        </div>
      </fieldset>
      {quote.custom ? <p className="platform-billing-notice" role="status">{quote.reason}</p> : <div className="pb-quote" aria-live="polite">
        <ul>{quote.lines.map((line) => <li key={line.key}><span><strong>{line.label}</strong><small>{line.detail}</small></span><span>{formatMwk(line.amount)}</span></li>)}</ul>
        {quote.cycle === "annual" && <ul><li><span><strong>Three terms</strong><small>Recurring items × 3</small></span><span>{formatMwk(quote.recurringBeforeDiscount)}</span></li>
          <li><span><strong>Annual discount</strong><small>{ANNUAL_DISCOUNT_PERCENT}% off recurring items</small></span><span>− {formatMwk(quote.annualDiscount)}</span></li></ul>}
        <p className="pb-quote-total"><span>{quote.cycle === "annual" ? "Recurring total per year" : "Recurring total per term"}</span><strong>{formatMwk(quote.recurringTotal)}</strong></p>
        {quote.oneOffTotal > 0 && <p className="pb-quote-total"><span>One-off (training)</span><strong>{formatMwk(quote.oneOffTotal)}</strong></p>}
        <ul className="pb-rules">{quote.notices.map((text) => <li key={text}>{text}</li>)}</ul>
      </div>}
    </div>
  </section>;
}

function CatalogueSetup({ plans, run, saving, accessToken }: { plans: Plan[]; run: Run; saving: boolean; accessToken: string }) {
  const [effectiveFrom, setEffectiveFrom] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [progress, setProgress] = useState("");
  const steps = useMemo(() => catalogueSetupSteps(plans), [plans]);
  const done = steps.length === 0;
  const ready = !!effectiveFrom && confirm && !done;

  function setup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready) return;
    void run(async () => {
      const effective = dayBoundary(effectiveFrom, false);
      const planIds = new Map(plans.map((plan) => [plan.code, plan.id]));
      const versionIds = new Map<string, string>();
      const keyOf = (step: Extract<SetupStep, { target: unknown }>) => `${step.target.planCode}|${step.target.interval}|${step.target.amount}`;
      for (const plan of plans) for (const version of plan.versions) versionIds.set(`${plan.code}|${version.billingInterval}|${version.amount}`, version.id);
      let completed = 0;
      try {
        for (const step of steps) {
          setProgress(`Working… ${completed} of ${steps.length} steps done`);
          if (step.kind === "create-plan") {
            const created = await request<{ id: string }>("/api/v1/platform/subscription-plans", accessToken, {
              method: "POST",
              body: JSON.stringify({ requestId: crypto.randomUUID(), code: step.planCode, displayName: PLAN_NAMES[step.planCode], description: PLAN_OWN_FEATURES[step.planCode].join(", ") }),
            });
            planIds.set(step.planCode, created.id);
          } else if (step.kind === "create-version") {
            const planId = planIds.get(step.target.planCode);
            if (!planId) throw new Error(`The ${PLAN_NAMES[step.target.planCode]} plan is missing.`);
            const created = await request<PlanVersion>(`/api/v1/platform/subscription-plans/${planId}/versions`, accessToken, {
              method: "POST",
              body: JSON.stringify({ requestId: crypto.randomUUID(), currency: CURRENCY, amount: step.target.amount, billingInterval: step.target.interval, entitlements: step.target.entitlements, limits: step.target.limits }),
            });
            versionIds.set(keyOf(step), created.id);
          } else {
            const versionId = versionIds.get(keyOf(step));
            if (!versionId) throw new Error("A plan version to activate could not be found.");
            await request<PlanVersion>(`/api/v1/platform/subscription-plan-versions/${versionId}/activate`, accessToken, {
              method: "POST", body: JSON.stringify({ requestId: crypto.randomUUID(), effectiveFrom: effective.toISOString() }),
            });
          }
          completed += 1;
        }
      } catch (reason) {
        setProgress(`Stopped after ${completed} of ${steps.length} steps. Nothing is duplicated if you run setup again.`);
        throw reason;
      }
      setProgress(""); setConfirm(false);
      return `The agreed packages are set up: ${steps.length} step${steps.length === 1 ? "" : "s"} completed. No school was assigned a plan and no invoice was issued.`;
    }, "Package setup failed.");
  }

  return <section className="workspace-card platform-billing-card">
    <div className="workspace-card-heading"><div><h2>Set up the agreed packages</h2><p>Creates Basic, Standard and Premium with the agreed prices for each student bracket, per term and per year, then activates them. Existing items are skipped.</p></div></div>
    {done ? <div className="platform-billing-empty"><CheckCircle2 size={22} /><strong>The agreed packages are set up</strong><p>All 18 priced versions exist and are active. Schools above 1,000 students are quoted individually.</p></div>
      : <form className="pb-form" onSubmit={setup}>
        <p className="pb-muted">{steps.length} step{steps.length === 1 ? "" : "s"} remaining. This writes to the live catalogue. It assigns no schools and issues no invoices. Subscription enforcement stays off.</p>
        <Field label="Prices take effect from" hint="Must be on or before the date a school's plan starts."><input type="date" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} required /></Field>
        <label className="pb-check"><input type="checkbox" checked={confirm} onChange={(event) => setConfirm(event.target.checked)} /><span>I confirm these are the approved prices and packages.</span></label>
        {progress && <p className="platform-billing-notice" role="status">{progress}</p>}
        <button className="workspace-primary" type="submit" disabled={saving || !ready}><Plus size={15} /> Set up packages</button>
      </form>}
    <p className="platform-billing-muted">The plan list only records features for now. Access is not restricted by plan while enforcement is off.</p>
  </section>;
}

/** The original free-form plan tools, kept for custom quotations (schools above 1,000 students) and other versions. */
function AdvancedPlans({ plans, run, saving, accessToken }: { plans: Plan[]; run: Run; saving: boolean; accessToken: string }) {
  const [planCode, setPlanCode] = useState("");
  const [planName, setPlanName] = useState("");
  const [planDescription, setPlanDescription] = useState("");
  const [selectedPlanId, setSelectedPlanId] = useState("");
  const [currency, setCurrency] = useState("");
  const [amount, setAmount] = useState("");
  const [billingInterval, setBillingInterval] = useState("");
  const [entitlementsText, setEntitlementsText] = useState("{}");
  const [limitsText, setLimitsText] = useState("{}");
  const [effectiveFrom, setEffectiveFrom] = useState("");
  const planId = selectedPlanId || plans[0]?.id || "";

  function createPlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const created = await request<{ id: string }>("/api/v1/platform/subscription-plans", accessToken, {
        method: "POST",
        body: JSON.stringify({ requestId: crypto.randomUUID(), code: planCode.trim().toLowerCase(), displayName: planName.trim(), description: planDescription.trim() || null }),
      });
      setPlanCode(""); setPlanName(""); setPlanDescription(""); setSelectedPlanId(created.id);
      return "Draft plan created. Add a version before offering it.";
    }, "Plan creation failed.");
  }
  function createVersion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const entitlements = JSON.parse(entitlementsText) as unknown;
      const limits = JSON.parse(limitsText) as unknown;
      if (!record(entitlements) || !record(limits)) throw new Error("Entitlements and limits must each be JSON objects.");
      if (!planId || !currency.trim() || !billingInterval) throw new Error("Choose a plan, currency and billing interval.");
      const parsedAmount = amount.trim() === "" ? null : Number(amount);
      if (parsedAmount !== null && (!Number.isFinite(parsedAmount) || parsedAmount < 0 || Math.round(parsedAmount * 100) !== parsedAmount * 100)) {
        throw new Error("Enter a valid price with no more than two decimal places, or leave it blank for an unpriced draft.");
      }
      await request<PlanVersion>(`/api/v1/platform/subscription-plans/${planId}/versions`, accessToken, {
        method: "POST",
        body: JSON.stringify({ requestId: crypto.randomUUID(), currency: currency.trim().toUpperCase(), amount: parsedAmount, billingInterval, entitlements, limits }),
      });
      setAmount("");
      return "Draft plan version created. It is not available to schools until explicitly activated.";
    }, "Plan version creation failed.");
  }
  function activateVersion(versionId: string) {
    if (!effectiveFrom) return;
    void run(async () => {
      await request<PlanVersion>(`/api/v1/platform/subscription-plan-versions/${versionId}/activate`, accessToken, {
        method: "POST", body: JSON.stringify({ requestId: crypto.randomUUID(), effectiveFrom: new Date(effectiveFrom).toISOString() }),
      });
      return "Plan version activated. Existing subscriptions retain their original plan version.";
    }, "Plan activation failed.");
  }

  return <section className="workspace-card platform-billing-card">
    <details className="pb-advanced">
      <summary>Advanced: custom plans and every plan version</summary>
      <p className="pb-muted">For custom quotations (above 1,000 students) and any version outside the agreed packages. Versions cannot be edited once created. Activate only after the price has been approved.</p>
      <h3>Plan catalogue</h3>
      <Field label="Effective date and time for activation"><input type="datetime-local" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} /></Field>
      {plans.length ? <ul className="pb-catalogue">{plans.map((plan) => <li key={plan.id}>
        <div className="pb-catalogue-head"><span><strong>{plan.name}</strong><small>{plan.code} · {plan.description || "No description"}</small></span><StatusPill status={plan.status} /></div>
        <ul className="pb-mini-list">{plan.versions.map((version) => <li key={version.id}>
          <span>v{version.version} · {formatAmount(version.amount, version.currency)} {intervalLabel(version.billingInterval)} · {plainStatus(version.status)}</span>
          {version.status === "draft" && <button type="button" className="workspace-secondary" disabled={saving || version.amount === null || !effectiveFrom} onClick={() => activateVersion(version.id)}>Activate</button>}
        </li>)}</ul>
      </li>)}</ul> : <p className="platform-billing-muted">No plans configured yet.</p>}
      <div className="pb-advanced-grid">
        <form className="pb-form" onSubmit={createPlan}>
          <h3>Create a plan</h3>
          <Field label="Plan code"><input value={planCode} onChange={(event) => setPlanCode(event.target.value)} placeholder="e.g. custom-school" pattern="[a-z0-9][a-z0-9_-]{1,47}" required /></Field>
          <Field label="Display name"><input value={planName} onChange={(event) => setPlanName(event.target.value)} minLength={2} maxLength={100} required /></Field>
          <Field label="Description"><input value={planDescription} onChange={(event) => setPlanDescription(event.target.value)} maxLength={1000} /></Field>
          <button className="workspace-primary" type="submit" disabled={saving}><Plus size={15} /> Create draft plan</button>
        </form>
        <form className="pb-form" onSubmit={createVersion}>
          <h3>Add a plan version</h3>
          <Field label="Plan"><select value={planId} onChange={(event) => setSelectedPlanId(event.target.value)} required><option value="">Choose a plan</option>{plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} · {plainStatus(plan.status)}</option>)}</select></Field>
          <div className="pb-form-grid pb-two">
            <Field label="Currency"><input value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} placeholder="MWK" maxLength={3} minLength={3} required /></Field>
            <Field label="Price" hint="Blank keeps it unpriced and unactivatable."><input type="number" value={amount} onChange={(event) => setAmount(event.target.value)} min="0" step="0.01" /></Field>
          </div>
          <Field label="Billing interval"><select value={billingInterval} onChange={(event) => setBillingInterval(event.target.value)} required><option value="">Choose interval</option><option value="monthly">Monthly</option><option value="termly">Per term</option><option value="annual">Per year</option></select></Field>
          <Field label="Feature entitlements (JSON)"><textarea value={entitlementsText} onChange={(event) => setEntitlementsText(event.target.value)} rows={3} spellCheck={false} /></Field>
          <Field label="Usage limits (JSON)"><textarea value={limitsText} onChange={(event) => setLimitsText(event.target.value)} rows={3} spellCheck={false} /></Field>
          <button className="workspace-primary" type="submit" disabled={saving || !plans.length}><Plus size={15} /> Save draft version</button>
        </form>
      </div>
    </details>
  </section>;
}
