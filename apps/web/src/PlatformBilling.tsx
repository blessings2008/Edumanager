import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WorkspaceContentSkeleton } from "./Skeleton";
import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import { RefreshCw, ShieldCheck, ReceiptText, Plus, CheckCircle2 } from "lucide-react";
import {
  ADD_ON_PRICES, ANNUAL_DISCOUNT_PERCENT, BRACKETS, CURRENCY, PLAN_CODES, PLAN_NAMES, PLAN_OWN_FEATURES, PRICED_BRACKETS, TERM_PRICES,
  activeVersionFor, addOnIncluded, addOnNote, allPlanFeatures, annualFromTerm, bracketById, bracketPricingStudents,
  buildQuote, catalogueSetupSteps, cyclePrice, eligibleAddOns, entitlementLabels, findTargetVersion, formatMwk, includedPlan, isOverdue, pendingSubscriptions,
  plainStatus, schoolsWithoutSubscription,
} from "./billingCatalogue";
import type { BillingCycle, BracketId, PlanCode, SetupStep } from "./billingCatalogue";
import { malawiDateTime, malawiDayBoundary } from "./billingDates";
import "./platform-billing.css";
import { Select } from "./SearchableSelect";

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
type UpcomingSubscriptionChange = { planCode: string; planName: string; amount: number; currency: string; billingInterval: string; studentLimit: number | null; periodStart: string; periodEnd: string };
type PlatformSubscription = {
  id: string; status: string; periodStart: string | null; periodEnd: string | null;
  planName: string; planCode: string; currency: string; amount: number | null; billingInterval: string;
  upcomingChange?: UpcomingSubscriptionChange | null;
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
type SchoolTrial = { isTrial: boolean; grantedAt: string; expiresAt: string; daysRemaining: number; expired: boolean };
type SchoolSubscriptionData = { subscription: SchoolSubscription | null; trial: SchoolTrial | null; invoices: SchoolInvoice[]; studentCount?: number; accessMode?: "full" | "grace" | "read_only"; graceUntil?: string | null; upcomingChange?: UpcomingSubscriptionChange | null };
type SchoolCheckoutPlan = { id: string; planCode: PlanCode; planName: string; version: number; currency: string; amount: number; billingInterval: string; limits: Record<string, unknown> };
type Tab = "overview" | "plans" | "assign" | "invoices" | "schools" | "settings";
type Run = (task: () => Promise<string | void>, fallbackError: string) => Promise<boolean>;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function formatDate(value: string | null | undefined): string {
  if (!value) return "Not set";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not set" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "Africa/Blantyre" }).format(date);
}
function formatAmount(amount: number | null, currency: string): string {
  if (amount === null || !Number.isFinite(amount)) return "Price not configured";
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount); }
  catch { return `${currency} ${amount.toFixed(2)}`; }
}
function intervalLabel(interval: string): string {
  return interval === "termly" ? "per term" : interval === "annual" ? "per year" : interval === "monthly" ? "per month" : interval;
}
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

function StatusPill({ status, label }: { status: string; label?: string }) {
  return <span className={`platform-billing-status status-${status}`}>{label ?? plainStatus(status)}</span>;
}
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="pb-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

export default function PlatformBilling({ schoolId, accessToken, mode }: {
  schoolId?: string; accessToken: string; mode: "school" | "platform";
}) {
  const [schoolData, setSchoolData] = useState<SchoolSubscriptionData | null>(null);
  const [schoolCheckoutPlans, setSchoolCheckoutPlans] = useState<SchoolCheckoutPlan[]>([]);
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
        const [result, checkoutPlans] = await Promise.all([
          request<SchoolSubscriptionData>(`/api/v1/schools/${encodeURIComponent(schoolId)}/subscription`, accessToken),
          request<SchoolCheckoutPlan[]>(`/api/v1/schools/${encodeURIComponent(schoolId)}/subscription/paychangu/options`, accessToken).catch(() => []),
        ]);
        if (generation === loadGeneration.current) {
          setSchoolData(result);
          setSchoolCheckoutPlans(Array.isArray(checkoutPlans) ? checkoutPlans : []);
        }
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

  if (loading) return <WorkspaceContentSkeleton />;

  if (mode === "school") return <SchoolSubscriptionView data={schoolData} plans={schoolCheckoutPlans} schoolId={schoolId ?? ""} accessToken={accessToken} error={error} onRefresh={() => setRefreshKey((v) => v + 1)} />;

  return <PlatformView
    tab={tab} setTab={setTab} plans={plans} schools={schools} invoices={invoices} accessToken={accessToken}
    error={error} notice={notice} saving={saving} run={run} focusSchool={focusSchool} setFocusSchool={setFocusSchool}
    onRefresh={() => setRefreshKey((v) => v + 1)}
  />;
}

/* ───────────────────────────── School owner / admin: read-only ───────────────────────────── */

function SchoolSubscriptionView({ data, plans, schoolId, accessToken, error, onRefresh }: {
  data: SchoolSubscriptionData | null; plans: SchoolCheckoutPlan[]; schoolId: string; accessToken: string; error: string; onRefresh: () => void;
}) {
  const subscription = data?.subscription ?? null;
  const trial = data?.trial ?? null;
  const showTrial = Boolean(trial?.isTrial && subscription?.plan.code === "premium_trial");
  const accessMode = data?.accessMode ?? "full";
  const graceUntil = data?.graceUntil ?? subscription?.graceUntil ?? null;
  const upcomingChange = data?.upcomingChange ?? null;
  const [paymentNotice, setPaymentNotice] = useState("");
  const [paymentError, setPaymentError] = useState("");
  const [checkingPayment, setCheckingPayment] = useState(false);
  const checkedReturn = useRef("");
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("payment") !== "return") return;
    const txRef = params.get("tx_ref");
    if (!txRef || checkedReturn.current === txRef) return;
    checkedReturn.current = txRef;
    setCheckingPayment(true);
    void request<{ status?: string }>(`/api/v1/payments/paychangu/status/${encodeURIComponent(txRef)}`, accessToken)
      .then((result) => {
        if (result.status === "confirmed") { setPaymentNotice("Payment confirmed. Your subscription period has been recorded; any next-renewal change will take effect on its scheduled start date."); onRefresh(); }
        else setPaymentNotice("Your payment is still processing. Refresh shortly to check the latest status.");
      })
      .catch(() => setPaymentError("We could not confirm the payment yet. It has not been marked as complete; please refresh shortly."))
      .finally(() => {
        setCheckingPayment(false);
        params.delete("payment"); params.delete("tx_ref");
        const query = params.toString();
        window.history.replaceState({}, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
      });
  }, [accessToken, onRefresh]);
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
  const accessNotice = accessMode === "grace"
    ? `Your paid period has ended. Full access continues${graceUntil ? ` until ${formatDate(graceUntil)}` : " during the seven-day grace period"}. Renew before then to avoid read-only access.`
    : accessMode === "read_only"
      ? "Your seven-day grace period has ended. Your school is now read-only. Your records are safe; renew below to restore full access."
      : attention[subscription?.status ?? ""] ?? "";
  const accessPill = accessMode === "grace"
    ? { status: "grace", label: "Grace period" }
    : accessMode === "read_only"
      ? { status: "expired", label: "Read-only" }
      : { status: subscription?.status ?? "active", label: undefined };
  return <div className="platform-billing-stack">
    {error && <p className="platform-billing-alert" role="alert">{error}</p>}
    {paymentError && <p className="platform-billing-alert" role="alert">{paymentError}</p>}
    {paymentNotice && <p className="platform-billing-notice" role="status">{paymentNotice}</p>}
    {checkingPayment && <p className="platform-billing-muted" role="status">Checking your PayChangu payment…</p>}
    {upcomingChange && <p className="platform-billing-notice" role="status">Next renewal paid and scheduled: <strong>{upcomingChange.planName}</strong> · {formatAmount(upcomingChange.amount, upcomingChange.currency)} {intervalLabel(upcomingChange.billingInterval)} · starts {formatDate(upcomingChange.periodStart)}. Your current plan remains active until that date.</p>}
    <PlanCards />
    <SchoolPlanSelector schoolId={schoolId} accessToken={accessToken} plans={plans} currentSubscription={subscription} studentCount={data?.studentCount ?? 0} accessMode={accessMode} upcomingChange={upcomingChange} onRefresh={onRefresh} />
    <section className="workspace-card platform-billing-card">
      <div className="workspace-card-heading">
        <div><span className="workspace-eyebrow">YOUR EDUMANAGER PLAN</span><h2>Subscription</h2><p>What your school pays Tambala Technologies to use EduManager. It is separate from the school fees parents pay your school.</p></div>
        <button className="workspace-secondary" type="button" onClick={onRefresh}><RefreshCw size={14} /> Refresh</button>
      </div>
      {subscription ? <>
        {showTrial && trial && <div className={`platform-billing-trial ${trial.expired ? "is-expired" : ""}`} role="status"><div><strong>{trial.expired ? "Your free trial has ended" : `${trial.daysRemaining} ${trial.daysRemaining === 1 ? "day" : "days"} left in your free trial`}</strong><p>{trial.expired ? accessMode === "grace" ? "Your trial has ended, but full access continues during the seven-day grace period. Choose a paid plan below before grace ends." : "Your school's records remain safe and have not been deleted. Choose a paid plan below to restore full access." : `Your Premium trial ends on ${formatDate(trial.expiresAt)}. You have full Premium access during the trial.`}</p></div><span>FREE TRIAL</span></div>}
        {accessNotice && <p className="platform-billing-alert" role="status">{accessNotice}</p>}
        <div className="pb-plan-head">
          <div><strong className="pb-plan-name">{subscription.plan.name}</strong><span className="pb-muted">{formatAmount(subscription.plan.amount, subscription.plan.currency)} {intervalLabel(subscription.plan.billingInterval)}</span></div>
          <StatusPill status={accessPill.status} label={accessPill.label} />
        </div>
        <div className="platform-billing-facts">
          <div><small>Current period</small><strong>{formatDate(subscription.currentPeriodStart)} – {formatDate(subscription.currentPeriodEnd)}</strong></div>
          <div><small>Next renewal</small><strong>{subscription.cancelAtPeriodEnd ? "Ends " : ""}{formatDate(subscription.currentPeriodEnd)}</strong></div>
          {subscription.graceUntil && <div><small>Grace period ends</small><strong>{formatDate(subscription.graceUntil)}</strong></div>}
        </div>
        {features.length > 0 && <div className="pb-included"><h3>What is included</h3><ul>{features.map((feature) => <li key={feature}><CheckCircle2 size={15} aria-hidden="true" />{feature}</li>)}</ul></div>}
      </> : <div className="platform-billing-empty"><ShieldCheck size={24} /><strong>No plan assigned yet</strong><p>Your school can choose a paid plan below. Your school's records remain safe during plan changes.</p></div>}
    </section>
  </div>;
}

function SchoolPlanSelector({ schoolId, accessToken, plans, currentSubscription, studentCount, accessMode, upcomingChange, onRefresh }: {
  schoolId: string; accessToken: string; plans: SchoolCheckoutPlan[]; currentSubscription: SchoolSubscription | null; studentCount: number; accessMode: "full" | "grace" | "read_only"; upcomingChange: UpcomingSubscriptionChange | null; onRefresh: () => void;
}) {
  const [plan, setPlan] = useState<PlanCode>("standard");
  const [cycle, setCycle] = useState<BillingCycle>("termly");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const currentCode = currentSubscription?.plan.code as PlanCode | undefined;
    if (currentCode && PLAN_CODES.includes(currentCode)) setPlan(currentCode);
    const currentCycle = currentSubscription?.plan.billingInterval;
    if (currentCycle === "termly" || currentCycle === "annual") setCycle(currentCycle);
  }, [currentSubscription]);
  const count = studentCount;
  const currentCapacity = Number(currentSubscription?.plan.limits?.maxStudents ?? 0);
  const maxStudents = currentCapacity >= count && currentCapacity > 0
    ? currentCapacity
    : count <= 200 ? 200 : count <= 500 ? 500 : 1000;
  const currentCapacityLabel = currentCapacity <= 200 ? "up to 200" : currentCapacity <= 500 ? "201–500" : currentCapacity <= 1000 ? "501–1,000" : "custom";
  const price = cyclePrice(plan, maxStudents, cycle);
  const selectedVersion = plans.find((item) => item.planCode === plan && item.billingInterval === cycle
    && item.currency === CURRENCY && item.amount === price && item.limits?.maxStudents === maxStudents);
  const activePaidSubscription = currentSubscription?.status === "active" && accessMode === "full";
  const matchesCurrentPaidPlan = Boolean(selectedVersion && currentSubscription
    && selectedVersion.planCode === currentSubscription.plan.code
    && selectedVersion.billingInterval === currentSubscription.plan.billingInterval
    && selectedVersion.limits?.maxStudents === currentSubscription.plan.limits?.maxStudents);
  const canCheckout = !upcomingChange;
  async function startCheckout() {
    setError("");
    if (!schoolId || !selectedVersion || price === null) {
      setError(count > 1000 ? "Schools above 1,000 students need a custom quotation." : "An active price for this plan and student bracket is not configured yet.");
      return;
    }
    setSaving(true);
    try {
      const result = await request<{ status: string; txRef: string; checkoutUrl?: string }>(
        `/api/v1/schools/${encodeURIComponent(schoolId)}/subscription/paychangu/checkout`, accessToken,
        { method: "POST", body: JSON.stringify({ planVersionId: selectedVersion.id, requestId: crypto.randomUUID() }) },
      );
      if (result.status === "confirmed") { onRefresh(); return; }
      if (!result.checkoutUrl) throw new Error("The payment provider did not return a checkout link.");
      window.location.assign(result.checkoutUrl);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to start PayChangu checkout.");
      setSaving(false);
    }
  }
  return <section className="workspace-card platform-billing-card">
    <div className="workspace-card-heading"><div><span className="workspace-eyebrow">PLAN OPTIONS</span><h2>Choose a subscription</h2><p>Compare plans and pay securely through PayChangu. Your plan changes only after payment is verified.</p></div></div>
    <div className="pb-form">
      <div className="pb-form-grid pb-two">
        <div className="pb-field"><span>Current active students</span><strong>{count.toLocaleString("en-GB")}</strong><small>{currentCapacity > 0 ? `Your current subscription is the ${currentCapacityLabel} student bracket (up to ${currentCapacity.toLocaleString("en-GB")} students).` : "Calculated from your school records. Applicants, transferred, withdrawn, graduated and archived students are excluded."}</small></div>
        <Field label="Billing cycle"><Select value={cycle} onChange={(event) => setCycle(event.target.value as BillingCycle)}><option value="termly">Per term</option><option value="annual">Annual (10% discount)</option></Select></Field>
      </div>
      <fieldset className="pb-addons"><legend>Select a plan</legend>
        {PLAN_CODES.map((code) => <label className="pb-check" key={code}>
          <input type="radio" name="school-plan" value={code} checked={plan === code} onChange={() => setPlan(code)} />
          <span><strong>{PLAN_NAMES[code]}</strong> — {allPlanFeatures(code).join(", ")}</span>
        </label>)}
      </fieldset>
      <div className="platform-billing-facts" aria-live="polite">
        <div><small>Selected plan</small><strong>{PLAN_NAMES[plan]}</strong></div>
        <div><small>Estimated price</small><strong>{price === null ? (count > 1000 ? "Custom quotation required" : count < 1 ? "Add active students to your records first" : "Price unavailable") : `${formatMwk(price)} ${cycle === "annual" ? "per year" : "per term"}`}</strong></div>
      </div>
      {error && <p className="platform-billing-alert" role="alert">{error}</p>}
      {activePaidSubscription && !upcomingChange && Number(currentSubscription?.plan.limits?.maxStudents ?? 0) > 0 && count > Number(currentSubscription?.plan.limits?.maxStudents) && <p className="platform-billing-alert" role="alert">Your school now has {count.toLocaleString("en-GB")} active students, above the {Number(currentSubscription?.plan.limits?.maxStudents).toLocaleString("en-GB")} students covered by your current bracket. Choose the higher bracket above and pay to schedule it for your next renewal on {formatDate(currentSubscription?.currentPeriodEnd)}. Your current paid access remains unchanged until then.</p>}
      <p className="platform-billing-muted">{upcomingChange
        ? "A next-renewal payment is already scheduled. Your current plan remains active until the scheduled date; another plan change can be scheduled after that period begins."
        : activePaidSubscription && !matchesCurrentPaidPlan
          ? `This payment is collected now and schedules ${PLAN_NAMES[plan]} to begin on ${formatDate(currentSubscription?.currentPeriodEnd)}. Your current plan and access remain unchanged until then.`
          : activePaidSubscription
            ? `This payment is collected now and renews your current ${PLAN_NAMES[plan]} plan from ${formatDate(currentSubscription?.currentPeriodEnd)}.`
            : selectedVersion ? "The selected price is available for checkout. Your paid access will begin after server-side payment verification." : "This plan and student bracket is not yet configured for online payment. Contact Tambala Technologies if you need help."} Payment is processed by PayChangu. EduManager activates the paid period only after server-side payment verification.</p>
      <button className="workspace-primary" type="button" disabled={saving || !selectedVersion || !canCheckout || price === null || !Number.isInteger(count) || count < 1} onClick={() => void startCheckout()}>
        {saving ? "Preparing secure checkout…" : upcomingChange ? "Next renewal already scheduled" : !selectedVersion || price === null ? "Online checkout unavailable" : activePaidSubscription && !matchesCurrentPaidPlan ? `Schedule next renewal · ${formatMwk(price)}` : activePaidSubscription ? `Renew with PayChangu · ${formatMwk(price)}` : `Continue to PayChangu · ${formatMwk(price)}`}
      </button>
    </div>
  </section>;
}

/* ───────────────────────────── Founder: Platform billing ───────────────────────────── */

type PlatformViewProps = {
  tab: Tab; setTab: (tab: Tab) => void; plans: Plan[]; schools: SchoolSummary[]; invoices: PlatformInvoice[]; accessToken: string;
  error: string; notice: string; saving: boolean; run: Run; focusSchool: string; setFocusSchool: (id: string) => void; onRefresh: () => void;
};
const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" }, { id: "plans", label: "Plans" }, { id: "assign", label: "Assign" },
  { id: "invoices", label: "Invoice history" }, { id: "schools", label: "School billing" }, { id: "settings", label: "Billing settings" },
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
      {tab === "plans" && <PlansTab {...props} />}
      {tab === "assign" && <AssignTab {...props} />}
      {tab === "invoices" && <InvoicesTab {...props} />}
      {tab === "schools" && <SchoolsTab {...props} />}
      {tab === "settings" && <BillingSettingsTab accessToken={props.accessToken} />}
    </div>
  </div>;
}


function BillingSettingsTab({ accessToken }: { accessToken: string }) {
  const [monthly, setMonthly] = useState(1);
  const [termly, setTermly] = useState(4);
  const [reason, setReason] = useState("");
  const [loadingSettings, setLoadingSettings] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const [settingsNotice, setSettingsNotice] = useState("");
  useEffect(() => {
    let active = true;
    void request<{ monthlyDurationMonths: number; termlyDurationMonths: number; annualDurationMonths: number }>(
      "/api/v1/platform/subscription-billing-settings", accessToken,
    ).then((value) => {
      if (!active) return;
      setMonthly(value.monthlyDurationMonths);
      setTermly(value.termlyDurationMonths);
    }).catch((error) => {
      if (active) setSettingsError(error instanceof Error ? error.message : "Unable to load billing settings.");
    }).finally(() => { if (active) setLoadingSettings(false); });
    return () => { active = false; };
  }, [accessToken]);
  async function saveSettings() {
    setSavingSettings(true); setSettingsError(""); setSettingsNotice("");
    try {
      const value = await request<{ monthlyDurationMonths: number; termlyDurationMonths: number; annualDurationMonths: number }>(
        "/api/v1/platform/subscription-billing-settings", accessToken,
        { method: "PUT", body: JSON.stringify({
          requestId: crypto.randomUUID(), monthlyDurationMonths: monthly,
          termlyDurationMonths: termly, annualDurationMonths: termly * 3, reason,
        }) },
      );
      setMonthly(value.monthlyDurationMonths); setTermly(value.termlyDurationMonths);
      setReason(""); setSettingsNotice("Billing durations saved. Existing paid periods and checkout sessions are unchanged.");
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : "Unable to save billing settings.");
    } finally { setSavingSettings(false); }
  }
  return <section className="workspace-card platform-billing-card">
    <div className="workspace-card-heading"><div><span className="workspace-eyebrow">FOUNDER CONTROLS</span><h2>Subscription billing periods</h2><p>Control how many calendar months each subscription cycle covers. Changes apply to new checkout sessions only; already-paid periods are preserved.</p></div></div>
    {loadingSettings && <p className="platform-billing-muted">Loading billing settings…</p>}
    {settingsError && <p className="platform-billing-alert" role="alert">{settingsError}</p>}
    {settingsNotice && <p className="platform-billing-notice" role="status">{settingsNotice}</p>}
    {!loadingSettings && <>
      <div className="pb-form-grid pb-two">
        <Field label="Monthly duration (months)"><input type="number" min={1} max={12} step={1} value={monthly} onChange={(event) => setMonthly(Number(event.target.value))} /></Field>
        <Field label="Termly duration (months)"><input type="number" min={1} max={12} step={1} value={termly} onChange={(event) => setTermly(Number(event.target.value))} /></Field>
        <Field label="Annual duration (months)"><input type="number" value={termly * 3} readOnly aria-readonly="true" /></Field>
      </div>
      <Field label="Reason for change"><input value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} placeholder="e.g. Align termly billing with the approved school calendar" /></Field>
      <p className="platform-billing-muted">Default values: 1 month, 4 months and 12 months. Durations are measured in calendar months, not fixed 30-day blocks.</p>
      <button className="workspace-primary" type="button" disabled={savingSettings || !Number.isInteger(monthly) || monthly < 1 || monthly > 12 || !Number.isInteger(termly) || termly < 1 || termly > 12 || reason.trim().length < 3} onClick={() => void saveSettings()}>
        {savingSettings ? "Saving…" : "Save billing periods"}
      </button>
    </>}
  </section>;
}

function OverviewTab({ schools, setTab, setFocusSchool }: PlatformViewProps) {
  const active = schools.filter((school) => school.subscription?.status === "active").length;
  const pendingIds = new Set(pendingSubscriptions(schools, Date.now()).map((school) => school.schoolId));
  schools.forEach((school) => { if (school.subscription?.upcomingChange) pendingIds.add(school.schoolId); });
  const pending = pendingIds.size;
  const unassigned = schoolsWithoutSubscription(schools);
  return <>
    <section className="pb-tiles" aria-label="Subscription summary">
      <div><small>Active subscriptions</small><strong>{active}</strong><span>of {schools.length} schools</span></div>
      <div><small>Pending subscriptions</small><strong>{pending}</strong><span>scheduled to start or renew</span></div>
      <div><small>Schools without a plan</small><strong>{unassigned.length}</strong></div>
    </section>
    <section className="workspace-card platform-billing-card">
      <div className="workspace-card-heading"><div><h2>Schools without a plan</h2><p>Review school subscription status.</p></div></div>
      {unassigned.length ? <ul className="pb-attention">{unassigned.map((school) => <li key={school.schoolId}><strong>{school.schoolName}</strong><button type="button" className="workspace-secondary" onClick={() => { setFocusSchool(school.schoolId); setTab("schools"); }}>View school</button></li>)}</ul> : <p className="platform-billing-muted">No schools without a plan.</p>}
    </section>
  </>;
}

/* ───────────── Schools: billing details for one school ───────────── */

function SchoolsTab({ schools, plans, invoices, run, saving, accessToken, focusSchool, setFocusSchool, setTab }: PlatformViewProps) {
  void plans;
  const [query, setQuery] = useState("");
  const filtered = schools.filter((school) => `${school.schoolName} ${school.schoolNumber ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="workspace-card platform-billing-card">
    <div className="workspace-card-heading"><div><h2>School billing</h2><p>Choose a school to see its plan, billing period and invoice history.</p></div></div>
    <Field label="Search schools"><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="School name or number" /></Field>
    {filtered.length === 0 ? <div className="platform-billing-empty"><strong>{schools.length ? "No schools match" : "No schools listed"}</strong></div>
      : <ul className="pb-school-list">{filtered.map((school) => {
        const open = focusSchool === school.schoolId;
        const sub = school.subscription;
        return <li key={school.schoolId} className={open ? "is-open" : ""}>
          <button type="button" className="pb-school-row" aria-expanded={open} onClick={() => setFocusSchool(open ? "" : school.schoolId)}>
            <span className="pb-school-main"><strong>{school.schoolName}</strong><small>{school.schoolNumber || "No school number"} · {plainStatus(school.schoolStatus)}</small></span>
            <span className="pb-school-plan">{sub ? <><strong>{sub.planName}</strong><small>{formatAmount(sub.amount, sub.currency)} {intervalLabel(sub.billingInterval)}</small>{sub.upcomingChange && <small>Next: {sub.upcomingChange.planName} · {formatDate(sub.upcomingChange.periodStart)}</small>}</> : <small>No plan</small>}</span>
            {sub ? <StatusPill status={sub.status} /> : <span className="platform-billing-status">Not set up</span>}
          </button>
          {open && <div className="pb-school-panel"><SchoolDetail school={school} invoices={invoices} run={run} saving={saving} accessToken={accessToken} setTab={setTab} /></div>}
        </li>;
      })}</ul>}
  </section>;
}

function SchoolDetail({ school, invoices }: { school: SchoolSummary; invoices: PlatformInvoice[]; run: Run; saving: boolean; accessToken: string; setTab: (tab: Tab) => void }) {
  const sub = school.subscription;
  const history = invoices.filter((invoice) => invoice.schoolId === school.schoolId);
  return <div className="pb-form">
    {sub ? <>
      <div className="pb-plan-head"><div><strong className="pb-plan-name">{sub.planName}</strong><span className="pb-muted">{formatAmount(sub.amount, sub.currency)} {intervalLabel(sub.billingInterval)}</span></div><StatusPill status={sub.status} /></div>
      <div className="platform-billing-facts"><div><small>Subscription period</small><strong>{formatDate(sub.periodStart)} – {formatDate(sub.periodEnd)}</strong></div></div>
      {sub.upcomingChange && <p className="platform-billing-notice" role="status">Next renewal: <strong>{sub.upcomingChange.planName}</strong> · {formatAmount(sub.upcomingChange.amount, sub.upcomingChange.currency)} {intervalLabel(sub.upcomingChange.billingInterval)} · starts {formatDate(sub.upcomingChange.periodStart)}. The current plan remains active until then.</p>}
    </> : <p className="platform-billing-muted">No subscription record yet.</p>}
    {history.length > 0 && <div><h3>Historical invoices</h3><ul className="pb-history">{history.map((invoice) => <li key={invoice.id}><strong>{invoice.invoiceNumber}</strong> · {formatAmount(invoice.total, invoice.currency)} · {plainStatus(invoice.status)}</li>)}</ul></div>}
  </div>;
}

/* ───────────── Assign a subscription: guided workflow ───────────── */

function Choice({ name, value, checked, onChange, title, detail, badge }: { name: string; value: string; checked: boolean; onChange: (value: string) => void; title: string; detail?: string; badge?: string }) {
  return <label className={`pb-choice${checked ? " is-checked" : ""}`}>
    <input type="radio" name={name} value={value} checked={checked} onChange={() => onChange(value)} />
    <span><strong>{title}</strong>{detail && <small>{detail}</small>}</span>{badge && <em>{badge}</em>}
  </label>;
}

function QuoteBreakdown({ quote }: { quote: ReturnType<typeof buildQuote> }) {
  if (quote.custom) return <p className="platform-billing-notice" role="status">{quote.reason}</p>;
  return <div className="pb-quote" aria-live="polite">
    <p className="pb-muted">Estimate only. The current billing API invoices the plan price only; add-ons shown here are not stored or invoiced yet.</p>
    <ul>{quote.lines.map((line) => <li key={line.key}><span><strong>{line.label}</strong><small>{line.detail}</small></span><span>{formatMwk(line.amount)}</span></li>)}</ul>
    {quote.cycle === "annual" && <ul><li><span><strong>Three terms</strong><small>Recurring items × 3</small></span><span>{formatMwk(quote.recurringBeforeDiscount)}</span></li>
      <li className="pb-discount"><span><strong>Annual discount</strong><small>{ANNUAL_DISCOUNT_PERCENT}% off recurring items</small></span><span>− {formatMwk(quote.annualDiscount)}</span></li></ul>}
    <p className="pb-quote-total"><span>{quote.cycle === "annual" ? "Recurring total per year" : "Recurring total per term"}</span><strong>{formatMwk(quote.recurringTotal)}</strong></p>
    {quote.oneOffTotal > 0 && <p className="pb-quote-total"><span>One-off (training)</span><strong>{formatMwk(quote.oneOffTotal)}</strong></p>}
    <ul className="pb-rules">{quote.notices.map((text) => <li key={text}>{text}</li>)}</ul>
  </div>;
}

function AssignTab({ schools, plans, run, saving, accessToken, focusSchool, setTab }: PlatformViewProps) {
  const eligible = schools.filter((school) => !school.subscription);
  const focused = schools.find((school) => school.schoolId === focusSchool);
  const [schoolId, setSchoolId] = useState(focused && !focused.subscription ? focused.schoolId : "");
  const [plan, setPlan] = useState<PlanCode>("standard");
  const [bracketId, setBracketId] = useState<BracketId | "">("");
  const [cycle, setCycle] = useState<BillingCycle>("termly");
  const [parentPortal, setParentPortal] = useState(false);
  const [mobileMoney, setMobileMoney] = useState(false);
  const [campuses, setCampuses] = useState("");
  const [training, setTraining] = useState("");
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [customVersionId, setCustomVersionId] = useState("");
  const [reason, setReason] = useState("");
  const [reviewing, setReviewing] = useState(false);

  const school = schools.find((item) => item.schoolId === schoolId);
  const students = bracketId ? bracketPricingStudents(bracketId) : 0;
  const custom = bracketId === "over1000";
  const eligibleAdd = eligibleAddOns(plan);
  const choice = { plan, parentPortal: parentPortal && eligibleAdd.parentPortal, mobileMoney: mobileMoney && eligibleAdd.mobileMoney, extraCampuses: Number(campuses) || 0, trainingSessions: Number(training) || 0 };
  const quote = buildQuote({ ...choice, students, cycle });
  const note = addOnNote(choice);
  const catalogueVersion = bracketId && !custom ? activeVersionFor(plans, plan, students, cycle) : null;
  const customVersions = plans.filter((item) => item.code === plan).flatMap((item) =>
    item.versions.filter((version) => version.status === "active" && version.amount !== null
      && version.currency === CURRENCY && version.billingInterval === cycle)
      .map((version) => ({ plan: item, version })),
  );
  const chosenCustom = customVersions.find((item) => item.version.id === customVersionId);
  const versionId = custom ? chosenCustom?.version.id ?? "" : catalogueVersion?.id ?? "";
  const dates = periodStart && periodEnd ? { start: malawiDayBoundary(periodStart, false), end: malawiDayBoundary(periodEnd, true) } : null;
  const datesOk = !!dates && dates.end > dates.start;
  const ready = !!school && !!bracketId && !!versionId && (!custom || !!chosenCustom) && datesOk && reason.trim().length >= 3;
  const planPrice = (code: PlanCode) => bracketId && !custom ? cyclePrice(code, bracketPricingStudents(bracketId), cycle) : null;

  function confirmAssign() {
    if (!ready || !dates || !school) return;
    void run(async () => {
      const result = await request<{ subscriptionId: string }>("/api/v1/platform/subscriptions/assign", accessToken, {
        method: "POST",
        body: JSON.stringify({
          requestId: crypto.randomUUID(), schoolId: school.schoolId, planVersionId: versionId,
          startsAt: dates.start.toISOString(), periodStart: dates.start.toISOString(), periodEnd: dates.end.toISOString(),
          reason: `${reason.trim()}${note ? ` ${note}` : ""}`.slice(0, 500),
        }),
      });
      setReviewing(false); setSchoolId(""); setBracketId(""); setReason(""); setPeriodStart(""); setPeriodEnd("");
      setParentPortal(false); setMobileMoney(false); setCampuses(""); setTraining("");
      return `Plan assigned to ${school.schoolName}. Reference: ${result.subscriptionId}. No invoice has been issued yet. Issue one from School billing.`;
    }, "Subscription assignment failed.");
  }

  if (eligible.length === 0) return <section className="workspace-card platform-billing-card"><div className="platform-billing-empty">
    <ShieldCheck size={24} /><strong>{schools.length ? "Every school already has a plan" : "No schools to assign yet"}</strong>
    <p>{schools.length ? "Plan changes are not available yet. They need a replacement workflow in the backend." : "Schools appear here once they are registered on EduManager."}</p>
    <button className="workspace-secondary" type="button" onClick={() => setTab("schools")}>View school billing</button></div></section>;

  if (reviewing && ready && school && dates) return <section className="workspace-card platform-billing-card">
    <div className="workspace-card-heading"><div><span className="workspace-eyebrow">STEP 7 OF 7</span><h2>Review and confirm</h2><p>Check everything below. Nothing is saved until you confirm.</p></div></div>
    <dl className="pb-review">
      <div><dt>School</dt><dd>{school.schoolName}</dd></div>
      <div><dt>Plan</dt><dd>{custom ? `${chosenCustom?.plan.name ?? "Custom"} (custom quotation)` : PLAN_NAMES[plan]}</dd></div>
      <div><dt>Student population</dt><dd>{bracketById(bracketId as BracketId).label}</dd></div>
      <div><dt>Billing</dt><dd>{cycle === "annual" ? `Annual (3 terms, ${ANNUAL_DISCOUNT_PERCENT}% discount)` : "Per term"}</dd></div>
      <div><dt>Billing period</dt><dd>{formatDate(dates.start.toISOString())} – {formatDate(dates.end.toISOString())}</dd></div>
      <div><dt>Add-ons</dt><dd>{note ? note.replace("Add-ons agreed (recorded only, not invoiced): ", "") : "None"}</dd></div>
      <div><dt>Reason</dt><dd>{reason.trim()}</dd></div>
    </dl>
    {custom ? <p className="pb-price-line"><strong>{formatAmount(chosenCustom?.version.amount ?? null, chosenCustom?.version.currency ?? CURRENCY)}</strong> {intervalLabel(chosenCustom?.version.billingInterval ?? "")}</p> : <QuoteBreakdown quote={quote} />}
    <p className="pb-confirm">Confirming assigns this plan to {school.schoolName} and records it in the audit trail. It does <strong>not</strong> issue an invoice or record a payment. The invoice will bill the plan price only; add-ons are noted but not charged by the system.</p>
    <div className="pb-actions">
      <button className="workspace-secondary" type="button" onClick={() => setReviewing(false)} disabled={saving}>Back to edit</button>
      <button className="workspace-primary" type="button" onClick={confirmAssign} disabled={saving}><CheckCircle2 size={15} /> Confirm and assign</button>
    </div>
  </section>;

  return <div className="pb-assign">
    <section className="workspace-card platform-billing-card pb-steps">
      <div className="workspace-card-heading"><div><h2>Assign a subscription</h2><p>Follow the steps. The price is calculated from the agreed pricing.</p></div></div>
      <ol className="pb-step-list">
        <li><h3><span>1</span>School</h3>
          <Field label="School without a plan"><Select value={schoolId} onChange={(event) => setSchoolId(event.target.value)}>
            <option value="">Choose a school</option>{eligible.map((item) => <option key={item.schoolId} value={item.schoolId}>{item.schoolName}{item.schoolNumber ? ` · ${item.schoolNumber}` : ""}</option>)}</Select></Field></li>
        <li><h3><span>2</span>Plan</h3>
          <div className="pb-choices pb-three" role="radiogroup" aria-label="Plan">{PLAN_CODES.map((code) => {
            const price = planPrice(code);
            return <Choice key={code} name="plan" value={code} checked={plan === code} onChange={(v) => { setPlan(v as PlanCode); setCustomVersionId(""); }} title={PLAN_NAMES[code]}
              detail={price !== null ? `${formatMwk(price)} ${cycle === "annual" ? "per year" : "per term"}` : `From ${formatMwk(TERM_PRICES[code].upto200)} per term`} />;
          })}</div></li>
        <li><h3><span>3</span>Student population</h3>
          <div className="pb-choices" role="radiogroup" aria-label="Student population">{BRACKETS.map((bracket) => <Choice key={bracket.id} name="bracket" value={bracket.id} checked={bracketId === bracket.id} onChange={(v) => setBracketId(v as BracketId)} title={bracket.label.replace(" students", "")} detail={bracket.id === "over1000" ? "Custom quotation" : "students"} />)}</div></li>
        <li><h3><span>4</span>Billing frequency</h3>
          <div className="pb-choices pb-two-up" role="radiogroup" aria-label="Billing frequency">
            <Choice name="cycle" value="termly" checked={cycle === "termly"} onChange={() => { setCycle("termly"); setCustomVersionId(""); }} title="Termly" detail="Billed per academic term" />
            <Choice name="cycle" value="annual" checked={cycle === "annual"} onChange={() => { setCycle("annual"); setCustomVersionId(""); }} title="Annual" detail="Three terms in one invoice" badge={`Save ${ANNUAL_DISCOUNT_PERCENT}%`} /></div></li>
        <li><h3><span>5</span>Add-ons <small>optional</small></h3>
          <div className="pb-addons-list">
            {eligibleAdd.parentPortal ? <label className="pb-check"><input type="checkbox" checked={parentPortal} onChange={(event) => setParentPortal(event.target.checked)} /><span>Parent portal ({formatMwk(ADD_ON_PRICES.parentPortal)} per term)</span></label> : <p className="pb-muted">Parent portal is already included in {PLAN_NAMES[plan]}.</p>}
            {eligibleAdd.mobileMoney ? <label className="pb-check"><input type="checkbox" checked={mobileMoney} onChange={(event) => setMobileMoney(event.target.checked)} /><span>Mobile-money collection ({formatMwk(ADD_ON_PRICES.mobileMoney)} per term, excluding provider charges)</span></label> : <p className="pb-muted">Mobile-money collection is already included in {PLAN_NAMES[plan]}.</p>}
            <div className="pb-form-grid pb-two">
              <Field label={`Additional campuses (${formatMwk(ADD_ON_PRICES.campus)} per term each)`}><input type="number" inputMode="numeric" min={0} step={1} value={campuses} onChange={(event) => setCampuses(event.target.value)} /></Field>
              <Field label={`Training sessions (${formatMwk(ADD_ON_PRICES.trainingSession)} each)`}><input type="number" inputMode="numeric" min={0} step={1} value={training} onChange={(event) => setTraining(event.target.value)} /></Field>
            </div>
            <p className="pb-muted">Important: selected add-ons are recorded in the assignment audit note only. EduManager cannot yet store or invoice them. SMS, payment-provider, setup and data-migration charges require separate quotations.</p>
          </div></li>
        <li><h3><span>6</span>Billing period and reason</h3>
          {custom && <>
            <p className="platform-billing-notice" role="status">Schools above 1,000 students need a custom quotation. Choose an active {PLAN_NAMES[plan]} version with {cycle} billing (create it under Plans → Advanced).</p>
            <Field label="Custom plan version"><Select value={customVersionId} onChange={(event) => setCustomVersionId(event.target.value)}>
              <option value="">Choose a matching active version</option>
              {customVersions.map(({ version }) => <option key={version.id} value={version.id}>v{version.version} · {formatAmount(version.amount, version.currency)} {intervalLabel(version.billingInterval)}</option>)}</Select></Field></>}
          <div className="pb-form-grid pb-two">
            <Field label="Billing period starts"><input type="date" value={periodStart} onChange={(event) => setPeriodStart(event.target.value)} /></Field>
            <Field label="Billing period ends"><input type="date" value={periodEnd} onChange={(event) => setPeriodEnd(event.target.value)} /></Field>
          </div>
          {dates && !datesOk && <p className="platform-billing-alert" role="alert">The period must end after it starts.</p>}
          <Field label="Reason (kept in the audit trail)"><textarea value={reason} onChange={(event) => setReason(event.target.value)} minLength={3} maxLength={300} rows={2} /></Field></li>
      </ol>
    </section>
    <aside className="workspace-card platform-billing-card pb-summary" aria-label="Price summary">
      <div className="workspace-card-heading"><div><h2>Price summary</h2><p>{school ? school.schoolName : "Choose a school to begin"}</p></div></div>
      {!bracketId ? <p className="pb-muted">Choose a student population to see the price.</p> : custom ? <QuoteBreakdown quote={quote} /> : <QuoteBreakdown quote={quote} />}
      {bracketId && !custom && !catalogueVersion && <p className="platform-billing-alert" role="status">This package is not active in the catalogue yet. <button type="button" className="pb-link" onClick={() => setTab("plans")}>Set up the agreed packages</button> first.</p>}
      {custom && !chosenCustom && <p className="platform-billing-alert" role="status">Choose an active custom version for {PLAN_NAMES[plan]} with {cycle} billing. Other plans and billing intervals cannot be assigned here.</p>}
       {custom && chosenCustom && <p className="pb-price-line"><strong>{formatAmount(chosenCustom.version.amount, chosenCustom.version.currency)}</strong> {intervalLabel(chosenCustom.version.billingInterval)}</p>}
       {note && <p className="pb-muted">{note}</p>}
      <button className="workspace-primary" type="button" disabled={!ready || saving} onClick={() => setReviewing(true)}>Review assignment</button>
      {!ready && <p className="pb-muted">Complete steps 1–6 to review.</p>}
    </aside>
  </div>;
}

/* ───────────── Invoices and payments ───────────── */

function InvoicesTab({ invoices }: PlatformViewProps) {
  const [filter, setFilter] = useState<"all" | "outstanding" | "overdue" | "paid">("outstanding");
  const [open, setOpen] = useState("");
  const now = Date.now();
  const shown = invoices.filter((invoice) => {
    if (filter === "all") return true;
    if (filter === "paid") return invoice.status === "paid";
    if (filter === "overdue") return isOverdue(invoice, now);
    return invoice.status !== "void" && invoice.outstanding > 0;
  });
  const selected = invoices.find((invoice) => invoice.id === open) ?? null;
  const statusOf = (invoice: PlatformInvoice) => (isOverdue(invoice, now) && invoice.status !== "overdue" ? "overdue" : invoice.status);
  const latestRef = (invoice: PlatformInvoice) => invoice.payments.find((payment) => payment.reference)?.reference ?? "—";
  return <>
    <section className="workspace-card platform-billing-card">
      <div className="workspace-card-heading"><div><h2>Invoices and payments</h2><p>Invoices issued to schools for EduManager. Payments are manual records, not verified bank or mobile-money settlements.</p></div></div>
      <Field label="Show"><Select value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}>
        <option value="outstanding">Awaiting payment</option><option value="overdue">Overdue</option><option value="paid">Paid</option><option value="all">All invoices</option></Select></Field>
      {shown.length === 0 ? <div className="platform-billing-empty"><ReceiptText size={22} /><strong>{invoices.length ? "No invoices in this view" : "No invoices have been issued"}</strong>
        <p>{invoices.length ? "Try another filter." : "Historical invoices will appear here."}</p></div> : <>
        <div className="pb-table-wrap pb-desktop-only"><table className="platform-billing-table"><thead><tr>
          <th scope="col">Invoice</th><th scope="col">School</th><th scope="col">Due</th><th scope="col">Amount</th><th scope="col">Paid</th><th scope="col">Status</th><th scope="col">Payment reference</th></tr></thead>
          <tbody>{shown.map((invoice) => <tr key={invoice.id} className={open === invoice.id ? "is-selected" : ""}>
            <td><button type="button" className="pb-link pb-cell-button" aria-expanded={open === invoice.id} onClick={() => setOpen(open === invoice.id ? "" : invoice.id)}>{invoice.invoiceNumber}</button></td>
            <td>{invoice.schoolName}</td><td>{formatDate(invoice.dueAt)}</td><td>{formatAmount(invoice.total, invoice.currency)}</td>
            <td>{formatAmount(invoice.paidTotal, invoice.currency)}</td><td><StatusPill status={statusOf(invoice)} /></td><td>{latestRef(invoice)}</td></tr>)}</tbody></table></div>
        <div className="pb-cards pb-mobile-only">{shown.map((invoice) => <button type="button" key={invoice.id} className="pb-row-card pb-row-button" aria-expanded={open === invoice.id} onClick={() => setOpen(open === invoice.id ? "" : invoice.id)}>
          <span><strong>{invoice.invoiceNumber}</strong><small>{invoice.schoolName}</small><small>Due {formatDate(invoice.dueAt)}</small></span>
          <span className="pb-row-end"><strong>{formatAmount(invoice.total, invoice.currency)}</strong><small>{invoice.outstanding > 0 ? `${formatAmount(invoice.outstanding, invoice.currency)} owed` : "Settled"}</small><StatusPill status={statusOf(invoice)} /></span>
        </button>)}</div></>}
    </section>
    {selected && <section className="workspace-card platform-billing-card" aria-label={`Invoice ${selected.invoiceNumber}`}>
      <div className="workspace-card-heading"><div><h2>{selected.invoiceNumber}</h2><p>{selected.schoolName}</p></div><button className="workspace-secondary" type="button" onClick={() => setOpen("")}>Close</button></div>
      <div className="platform-billing-facts">
        <div><small>Billing period</small><strong>{formatDate(selected.billingPeriodStart)} – {formatDate(selected.billingPeriodEnd)}</strong></div>
        <div><small>Due</small><strong>{formatDate(selected.dueAt)}</strong></div>
        <div><small>Tax</small><strong>{formatAmount(selected.taxAmount, selected.currency)}</strong></div>
        <div><small>Total</small><strong>{formatAmount(selected.total, selected.currency)}</strong></div>
        <div><small>Paid so far</small><strong>{formatAmount(selected.paidTotal, selected.currency)}</strong></div>
        <div><small>Still owed</small><strong>{formatAmount(selected.outstanding, selected.currency)}</strong></div>
      </div>
      <h3 className="pb-h3">Payments recorded</h3>
      {selected.payments.length ? <ul className="pb-mini-list">{selected.payments.map((payment) => <li key={payment.id}><span>{formatDate(payment.receivedAt)} · reference {payment.reference || "none"}</span><span>{formatAmount(payment.amount, payment.currency)}</span></li>)}</ul> : <p className="platform-billing-muted">No payments recorded yet.</p>}
    </section>}
  </>;
}

function PlansTab({ plans, run, saving, accessToken, onRefresh }: PlatformViewProps) {
  return <>
    <PlanCards />
    <ComparisonMatrix />
    <QuoteCalculator />
    <CatalogueSetup plans={plans} run={run} saving={saving} accessToken={accessToken} onRefresh={onRefresh} />
    <AdvancedPlans plans={plans} run={run} saving={saving} accessToken={accessToken} />
  </>;
}

function PlanCards() {
  return <section className="workspace-card platform-billing-card">
    <div className="workspace-card-heading"><div><span className="workspace-eyebrow">PLAN CATALOGUE</span><h2>Basic, Standard and Premium</h2><p>Prices are per academic term, set by the school's student population. Annual billing is three terms less {ANNUAL_DISCOUNT_PERCENT}%.</p></div></div>
    <div className="pb-plan-cards">{PLAN_CODES.map((code) => {
      const base = includedPlan(code);
      return <article key={code} className={`pb-plan-card pb-plan-${code}`}>
        <header><h3>{PLAN_NAMES[code]}</h3><p className="pb-from">From <strong>{formatMwk(TERM_PRICES[code].upto200)}</strong> <span>per term</span></p></header>
        <p className="pb-muted">{base ? `Everything in ${PLAN_NAMES[base]}, plus:` : "Includes:"}</p>
        <ul className="pb-features">{PLAN_OWN_FEATURES[code].map((feature) => <li key={feature}><CheckCircle2 size={15} aria-hidden="true" />{feature}</li>)}</ul>
        <dl className="pb-bracket-prices">{PRICED_BRACKETS.map((bracket) => {
          const term = TERM_PRICES[code][bracket.id as keyof typeof TERM_PRICES.basic];
          return <div key={bracket.id}><dt>{bracket.label.replace(" students", "")}</dt><dd><strong>{formatMwk(term)}</strong><small>{formatMwk(annualFromTerm(term))} a year</small></dd></div>;
        })}<div><dt>Above 1,000</dt><dd><strong>Custom</strong><small>individual quotation</small></dd></div></dl>
      </article>;
    })}</div>
    <ul className="pb-rules">
      <li><strong>Add-on rates (quoted separately; not yet stored or invoiced by EduManager):</strong> Parent portal for Basic {formatMwk(ADD_ON_PRICES.parentPortal)} per term · Mobile-money collection {formatMwk(ADD_ON_PRICES.mobileMoney)} per term, excluding provider charges · Additional campus {formatMwk(ADD_ON_PRICES.campus)} per term per campus · Training {formatMwk(ADD_ON_PRICES.trainingSession)} per session · SMS at provider cost + 20%.</li>
      <li><strong>Quoted separately:</strong> setup and data-migration fees (individual quotations; waivers need approval). SMS and payment-provider charges are always separate. Schools keep their data when they change plan.</li>
    </ul>
  </section>;
}

function ComparisonMatrix() {
  const features = allPlanFeatures("premium");
  return <section className="workspace-card platform-billing-card">
    <div className="workspace-card-heading"><div><h2>What each plan includes</h2><p>Each plan includes everything in the one before it.</p></div></div>
    <div className="pb-table-wrap"><table className="platform-billing-table pb-matrix">
      <caption className="pb-sr-only">Features included in each plan</caption>
      <thead><tr><th scope="col">Feature</th>{PLAN_CODES.map((code) => <th key={code} scope="col">{PLAN_NAMES[code]}</th>)}</tr></thead>
      <tbody>{features.map((feature) => <tr key={feature}><th scope="row">{feature}</th>{PLAN_CODES.map((code) => {
        const has = allPlanFeatures(code).includes(feature);
        return <td key={code}>{has ? <><CheckCircle2 size={16} aria-hidden="true" className="pb-yes" /><span className="pb-sr-only">Included</span></> : <><span aria-hidden="true" className="pb-no">—</span><span className="pb-sr-only">Not included</span></>}</td>;
      })}</tr>)}</tbody></table></div>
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
        <Field label="Plan"><Select value={plan} onChange={(event) => setPlan(event.target.value as PlanCode)}>{PLAN_CODES.map((code) => <option key={code} value={code}>{PLAN_NAMES[code]}</option>)}</Select></Field>
        <Field label="Number of students"><input type="number" inputMode="numeric" min={1} step={1} value={students} onChange={(event) => setStudents(event.target.value)} /></Field>
        <Field label="Billing"><Select value={cycle} onChange={(event) => setCycle(event.target.value as BillingCycle)}><option value="termly">Per term</option><option value="annual">Annual</option></Select></Field>
      </div>
      <fieldset className="pb-addons"><legend>Optional add-ons</legend>
        <label className="pb-check"><input type="checkbox" checked={parentPortal && !addOnIncluded("parentPortal", plan)} disabled={addOnIncluded("parentPortal", plan)} onChange={(event) => setParentPortal(event.target.checked)} /><span>Parent portal {addOnIncluded("parentPortal", plan) ? "(already included)" : `(${formatMwk(ADD_ON_PRICES.parentPortal)} per term)`}</span></label>
        <label className="pb-check"><input type="checkbox" checked={mobileMoney && !addOnIncluded("mobileMoney", plan)} disabled={addOnIncluded("mobileMoney", plan)} onChange={(event) => setMobileMoney(event.target.checked)} /><span>Mobile-money collection {addOnIncluded("mobileMoney", plan) ? "(already included)" : `(${formatMwk(ADD_ON_PRICES.mobileMoney)} per term, excl. provider charges)`}</span></label>
        <div className="pb-form-grid pb-two">
          <Field label={`Additional campuses (${formatMwk(ADD_ON_PRICES.campus)} per term each)`}><input type="number" inputMode="numeric" min={0} step={1} value={campuses} onChange={(event) => setCampuses(event.target.value)} /></Field>
          <Field label={`Training sessions (${formatMwk(ADD_ON_PRICES.trainingSession)} each)`}><input type="number" inputMode="numeric" min={0} step={1} value={training} onChange={(event) => setTraining(event.target.value)} /></Field>
        </div>
      </fieldset>
      <QuoteBreakdown quote={quote} />
    </div>
  </section>;
}

function CatalogueSetup({ plans, run, saving, accessToken, onRefresh }: { plans: Plan[]; run: Run; saving: boolean; accessToken: string; onRefresh: () => void }) {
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
      // This control is type="date", so interpret it as the start of that calendar day in Malawi.
      const effective = malawiDayBoundary(effectiveFrom, false);
      if (Number.isNaN(effective.getTime())) throw new Error("Enter a valid effective date.");
      const planIds = new Map(plans.map((plan) => [plan.code, plan.id]));
      const versionIds = new Map<string, string>();
      const keyOf = (step: Extract<SetupStep, { target: unknown }>) => `${step.target.planCode}|${step.target.interval}|${step.target.amount}`;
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
            const createdVersionId = versionIds.get(keyOf(step));
            const existingVersion = findTargetVersion(plans, step.target);
            const versionId = createdVersionId ?? (existingVersion?.status === "draft" ? existingVersion.id : "");
            if (!versionId) throw new Error("A matching draft package version to activate could not be found. Refresh the catalogue and retry.");
            await request<PlanVersion>(`/api/v1/platform/subscription-plan-versions/${versionId}/activate`, accessToken, {
              method: "POST", body: JSON.stringify({ requestId: crypto.randomUUID(), effectiveFrom: effective.toISOString() }),
            });
          }
          completed += 1;
        }
      } catch (reason) {
        setProgress(`Stopped after ${completed} of ${steps.length} steps. Some records may already have been saved. Refresh the catalogue before retrying; setup will inspect saved records and continue from there.`);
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
        {progress && <div><p className="platform-billing-notice" role="status">{progress}</p><button type="button" className="workspace-secondary" onClick={onRefresh}>Refresh catalogue</button></div>}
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
        method: "POST", body: JSON.stringify({ requestId: crypto.randomUUID(), effectiveFrom: malawiDateTime(effectiveFrom).toISOString() }),
      });
      return "Plan version activated. Existing subscriptions retain their original plan version.";
    }, "Plan activation failed.");
  }

  return <section className="workspace-card platform-billing-card">
    <details className="pb-advanced">
      <summary>Advanced: custom plans and every plan version</summary>
      <p className="pb-muted">For custom quotations (above 1,000 students) and any version outside the agreed packages. Versions cannot be edited once created. Activate only after the price has been approved.</p>
      <h3>Plan catalogue</h3>
      <Field label="Effective date and time for activation (Malawi time)"><input type="datetime-local" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} /></Field>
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
          <Field label="Plan"><Select value={planId} onChange={(event) => setSelectedPlanId(event.target.value)} required><option value="">Choose a plan</option>{plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} · {plainStatus(plan.status)}</option>)}</Select></Field>
          <div className="pb-form-grid pb-two">
            <Field label="Currency"><input value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} placeholder="MWK" maxLength={3} minLength={3} required /></Field>
            <Field label="Price" hint="Blank keeps it unpriced and unactivatable."><input type="number" value={amount} onChange={(event) => setAmount(event.target.value)} min="0" step="0.01" /></Field>
          </div>
          <Field label="Billing interval"><Select value={billingInterval} onChange={(event) => setBillingInterval(event.target.value)} required><option value="">Choose interval</option><option value="monthly">Monthly</option><option value="termly">Per term</option><option value="annual">Per year</option></Select></Field>
          <Field label="Feature entitlements (JSON)"><textarea value={entitlementsText} onChange={(event) => setEntitlementsText(event.target.value)} rows={3} spellCheck={false} /></Field>
          <Field label="Usage limits (JSON)"><textarea value={limitsText} onChange={(event) => setLimitsText(event.target.value)} rows={3} spellCheck={false} /></Field>
          <button className="workspace-primary" type="submit" disabled={saving || !plans.length}><Plus size={15} /> Save draft version</button>
        </form>
      </div>
    </details>
  </section>;
}
