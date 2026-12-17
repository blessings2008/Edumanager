import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { RefreshCw, ShieldCheck, ReceiptText, Plus, CheckCircle2 } from "lucide-react";
import "./platform-billing.css";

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

export default function PlatformBilling({ schoolId, accessToken, mode }: {
  schoolId?: string; accessToken: string; mode: "school" | "platform";
}) {
  const [schoolData, setSchoolData] = useState<SchoolSubscriptionData | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [schools, setSchools] = useState<SchoolSummary[]>([]);
  const [invoices, setInvoices] = useState<PlatformInvoice[]>([]);
  const [invoiceSubscriptionId, setInvoiceSubscriptionId] = useState("");
  const [invoiceDueAt, setInvoiceDueAt] = useState("");
  const [invoiceTaxAmount, setInvoiceTaxAmount] = useState("");
  const [invoiceReason, setInvoiceReason] = useState("");
  const [paymentInvoiceId, setPaymentInvoiceId] = useState("");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentCurrency, setPaymentCurrency] = useState("");
  const [paymentReference, setPaymentReference] = useState("");
  const [paymentReceivedAt, setPaymentReceivedAt] = useState("");
  const [paymentReason, setPaymentReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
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
  const [assignmentSchoolId, setAssignmentSchoolId] = useState("");
  const [assignmentPlanVersionId, setAssignmentPlanVersionId] = useState("");
  const [assignmentStartsAt, setAssignmentStartsAt] = useState("");
  const [assignmentPeriodStart, setAssignmentPeriodStart] = useState("");
  const [assignmentPeriodEnd, setAssignmentPeriodEnd] = useState("");
  const [assignmentReason, setAssignmentReason] = useState("");
  const loadGeneration = useRef(0);

  const load = useCallback(async () => {
    const generation = ++loadGeneration.current;
    setLoading(true); setError("");
    if (mode === "school") setSchoolData(null);
    else { setPlans([]); setSchools([]); }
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
          setSelectedPlanId(current => current || planRows[0]?.id || "");
        }
      }
    } catch (reason) {
      if (generation === loadGeneration.current) setError(reason instanceof Error ? reason.message : "Unable to load subscription information.");
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  }, [mode, schoolId, accessToken]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  async function createPlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    try {
      const created = await request<{ id: string }>("/api/v1/platform/subscription-plans", accessToken, {
        method: "POST",
        body: JSON.stringify({ requestId: crypto.randomUUID(), code: planCode.trim().toLowerCase(), displayName: planName.trim(), description: planDescription.trim() || null }),
      });
      setPlanCode(""); setPlanName(""); setPlanDescription("");
      setSelectedPlanId(created.id);
      setNotice("Draft plan created. Add a version before offering it.");
      setRefreshKey(value => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Plan creation failed.");
    } finally { setSaving(false); }
  }

  async function createVersion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    try {
      const entitlements = JSON.parse(entitlementsText) as unknown;
      const limits = JSON.parse(limitsText) as unknown;
      if (!record(entitlements) || !record(limits)) throw new Error("Entitlements and limits must each be JSON objects.");
      if (!selectedPlanId || !currency.trim() || !billingInterval) throw new Error("Choose a plan, currency and billing interval.");
      const parsedAmount = amount.trim() === "" ? null : Number(amount);
      if (parsedAmount !== null && (!Number.isFinite(parsedAmount) || parsedAmount < 0 || Math.round(parsedAmount * 100) !== parsedAmount * 100)) {
        throw new Error("Enter a valid price with no more than two decimal places, or leave it blank for an unpriced draft.");
      }
      await request<PlanVersion>(`/api/v1/platform/subscription-plans/${selectedPlanId}/versions`, accessToken, {
        method: "POST",
        body: JSON.stringify({
          requestId: crypto.randomUUID(), currency: currency.trim().toUpperCase(),
          amount: parsedAmount, billingInterval, entitlements, limits,
        }),
      });
      setAmount(""); setNotice("Draft plan version created. It is not available to schools until explicitly activated.");
      setRefreshKey(value => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Plan version creation failed.");
    } finally { setSaving(false); }
  }

  async function activateVersion(versionId: string) {
    if (!effectiveFrom) { setError("Choose the effective date before activating a plan version."); return; }
    setSaving(true); setError(""); setNotice("");
    try {
      await request<PlanVersion>(`/api/v1/platform/subscription-plan-versions/${versionId}/activate`, accessToken, {
        method: "POST",
        body: JSON.stringify({ requestId: crypto.randomUUID(), effectiveFrom: new Date(effectiveFrom).toISOString() }),
      });
      setNotice("Plan version activated. Existing subscriptions retain their original plan version.");
      setRefreshKey(value => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Plan activation failed.");
    } finally { setSaving(false); }
  }

  async function issueSubscriptionInvoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    try {
      if (!invoiceSubscriptionId || !invoiceDueAt || invoiceTaxAmount.trim() === "") {
        throw new Error("Choose a subscription, due date and explicit tax amount. Enter 0 only if that treatment has been approved.");
      }
      const dueAt = new Date(invoiceDueAt);
      if (Number.isNaN(dueAt.getTime())) throw new Error("Enter a valid invoice due date.");
      if (!/^(?:0|[1-9]\\d{0,11})(?:\\.\\d{1,2})?$/.test(invoiceTaxAmount)) throw new Error("Tax amount must be a non-negative amount with up to two decimal places.");
      const result = await request<{ invoiceNumber: string }>("/api/v1/platform/subscription-invoices/issue", accessToken, {
        method: "POST",
        body: JSON.stringify({
          requestId: crypto.randomUUID(), subscriptionId: invoiceSubscriptionId,
          dueAt: dueAt.toISOString(), taxAmount: invoiceTaxAmount, reason: invoiceReason.trim(),
        }),
      });
      setNotice(`Invoice ${result.invoiceNumber} issued.`);
      setInvoiceSubscriptionId(""); setInvoiceDueAt(""); setInvoiceTaxAmount(""); setInvoiceReason("");
      setRefreshKey(value => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Invoice issuance failed.");
    } finally { setSaving(false); }
  }

  async function confirmSubscriptionPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    try {
      const invoice = invoices.find(row => row.id === paymentInvoiceId);
      if (!invoice) throw new Error("Choose an outstanding invoice.");
      if (!paymentReceivedAt || !paymentAmount || !paymentReference.trim()) throw new Error("Enter the amount, payment reference and date received.");
      const receivedAt = new Date(paymentReceivedAt);
      if (Number.isNaN(receivedAt.getTime()) || receivedAt.getTime() > Date.now()) throw new Error("Received date must be valid and cannot be in the future.");
      if (!/^(?:0|[1-9]\\d{0,11})(?:\\.\\d{1,2})?$/.test(paymentAmount) || Number(paymentAmount) <= 0) throw new Error("Payment amount must be positive and have up to two decimal places.");
      const result = await request<{ invoiceStatus: string; outstanding: number }>(
        `/api/v1/platform/subscription-invoices/${encodeURIComponent(invoice.id)}/payments/confirm`, accessToken, {
          method: "POST",
          body: JSON.stringify({
            requestId: crypto.randomUUID(), amount: paymentAmount, currency: paymentCurrency,
            paymentReference: paymentReference.trim(), receivedAt: receivedAt.toISOString(),
            reason: paymentReason.trim(),
          }),
        });
      setNotice(`Payment recorded. Invoice status: ${result.invoiceStatus.replaceAll("_", " ")}. Outstanding: ${formatAmount(result.outstanding, invoice.currency)}. This is a manual record, not independent settlement verification.`);
      setPaymentInvoiceId(""); setPaymentAmount(""); setPaymentCurrency(""); setPaymentReference(""); setPaymentReceivedAt(""); setPaymentReason("");
      setRefreshKey(value => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Payment confirmation failed.");
    } finally { setSaving(false); }
  }

  async function assignSubscription(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    try {
      if (!assignmentSchoolId || !assignmentPlanVersionId || !assignmentStartsAt || !assignmentPeriodStart || !assignmentPeriodEnd) {
        throw new Error("Choose a school, an active priced plan version and all billing dates.");
      }
      const startsAt = new Date(assignmentStartsAt);
      const periodStart = new Date(assignmentPeriodStart);
      const periodEnd = new Date(assignmentPeriodEnd);
      if ([startsAt, periodStart, periodEnd].some(date => Number.isNaN(date.getTime()))
        || startsAt > periodStart || periodEnd <= periodStart) {
        throw new Error("The billing period must end after it starts, and the subscription start cannot be after the period start.");
      }
      const result = await request<{ subscriptionId: string }>("/api/v1/platform/subscriptions/assign", accessToken, {
        method: "POST",
        body: JSON.stringify({
          requestId: crypto.randomUUID(), schoolId: assignmentSchoolId,
          planVersionId: assignmentPlanVersionId, startsAt: startsAt.toISOString(),
          periodStart: periodStart.toISOString(), periodEnd: periodEnd.toISOString(),
          reason: assignmentReason.trim(),
        }),
      });
      setNotice(`Subscription assigned successfully. Reference: ${result.subscriptionId}`);
      setAssignmentReason("");
      setRefreshKey(value => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Subscription assignment failed.");
    } finally { setSaving(false); }
  }

  if (loading) return <section className="workspace-card platform-billing-state"><span className="workspace-eyebrow">SUBSCRIPTION</span><p>Loading subscription information…</p></section>;

  if (mode === "school") {
    const subscription = schoolData?.subscription ?? null;
    return <div className="platform-billing-stack">
      {error && <p className="platform-billing-alert" role="alert">{error}</p>}
      <section className="workspace-card platform-billing-card">
        <div className="workspace-card-heading"><div><span className="workspace-eyebrow">PLATFORM SUBSCRIPTION</span><h2>Current plan</h2><p>EduManager access for this school. This is separate from tuition and other school fee payments.</p></div><button className="workspace-secondary" onClick={() => setRefreshKey(value => value + 1)}><RefreshCw size={15}/> Refresh</button></div>
        {subscription ? <>
          <div className="platform-billing-plan"><div><strong>{subscription.plan.name}</strong><small>{subscription.plan.code}</small></div><span className={`platform-billing-status status-${subscription.status}`}>{subscription.status.replaceAll("_", " ")}</span></div>
          <div className="platform-billing-facts">
            <div><small>Plan price</small><strong>{formatAmount(subscription.plan.amount, subscription.plan.currency)}</strong></div>
            <div><small>Billing interval</small><strong>{subscription.plan.billingInterval}</strong></div>
            <div><small>Current period ends</small><strong>{formatDate(subscription.currentPeriodEnd)}</strong></div>
            <div><small>Grace deadline</small><strong>{formatDate(subscription.graceUntil)}</strong></div>
          </div>
          <p className="platform-billing-muted">Plan access is managed by Tambala Technologies. Contact your school administrator for billing questions.</p>
        </> : <div className="platform-billing-empty"><ShieldCheck size={24}/><strong>No platform subscription assigned</strong><p>Your school does not currently have an EduManager subscription record. Contact Tambala Technologies for onboarding and plan information.</p></div>}
      </section>
      <section className="workspace-card platform-billing-card">
        <div className="workspace-card-heading"><div><h2>Subscription invoices</h2><p>Invoices issued for EduManager platform access.</p></div></div>
        {schoolData?.invoices.length ? <div className="platform-billing-table-wrap"><table className="platform-billing-table"><thead><tr><th>Invoice</th><th>Issued</th><th>Due</th><th>Total</th><th>Status</th></tr></thead><tbody>{schoolData.invoices.map(invoice => <tr key={invoice.id}><td>{invoice.invoiceNumber}</td><td>{formatDate(invoice.issuedAt)}</td><td>{formatDate(invoice.dueAt)}</td><td>{formatAmount(invoice.total, invoice.currency)}</td><td><span className={`platform-billing-status status-${invoice.status}`}>{invoice.status}</span></td></tr>)}</tbody></table></div> : <div className="platform-billing-empty"><ReceiptText size={22}/><strong>No subscription invoices</strong><p>Platform subscription invoices will appear here when issued.</p></div>}
      </section>
    </div>;
  }

  return <div className="platform-billing-stack">
    {error && <p className="platform-billing-alert" role="alert">{error}</p>}
    {notice && <p className="platform-billing-notice" role="status"><CheckCircle2 size={16}/>{notice}</p>}
    <section className="workspace-card platform-billing-card">
      <div className="workspace-card-heading"><div><span className="workspace-eyebrow">TAMBALA ADMINISTRATION</span><h2>Platform subscriptions</h2><p>Configure plans and review school subscription status. No school fee ledgers are changed here.</p></div><button className="workspace-secondary" onClick={() => setRefreshKey(value => value + 1)}><RefreshCw size={15}/> Refresh</button></div>
      <div className="platform-billing-summary">
        <div><small>Configured plans</small><strong>{plans.length}</strong></div>
        <div><small>Schools listed</small><strong>{schools.length}</strong></div>
        <div><small>Active subscriptions</small><strong>{schools.filter(item => item.subscription?.status === "active").length}</strong></div>
      </div>
      <div className="platform-billing-school-list">{schools.map(school => <article key={school.schoolId}><div><strong>{school.schoolName}</strong><small>{school.schoolNumber || school.schoolId} · {school.schoolStatus}</small></div>{school.subscription ? <div className="platform-billing-school-plan"><span>{school.subscription.planName}</span><small>{school.subscription.status} · {formatAmount(school.subscription.amount, school.subscription.currency)}</small></div> : <span className="platform-billing-status status-draft">No subscription</span>}</article>)}</div>
    </section>
    <section className="workspace-card platform-billing-card">
      <div className="workspace-card-heading"><div><h2>Assign a subscription</h2><p>Assign an active, priced plan version to a school. Dates and the reason are recorded in the audit trail. This does not issue an invoice or confirm payment.</p></div></div>
      <form className="platform-billing-form" onSubmit={assignSubscription}>
        <label>School<select value={assignmentSchoolId} onChange={event => setAssignmentSchoolId(event.target.value)} required>
          <option value="">Choose a school</option>
          {schools.filter(school => !school.subscription).map(school => <option key={school.schoolId} value={school.schoolId}>{school.schoolName} · {school.schoolNumber || school.schoolId}</option>)}
        </select></label>
        <label>Active priced plan version<select value={assignmentPlanVersionId} onChange={event => setAssignmentPlanVersionId(event.target.value)} required>
          <option value="">Choose a plan version</option>
          {plans.flatMap(plan => plan.versions.filter(version => version.status === "active" && version.amount !== null).map(version =>
            <option key={version.id} value={version.id}>{plan.name} v{version.version} · {formatAmount(version.amount, version.currency)} / {version.billingInterval}</option>
          ))}
        </select></label>
        <div className="platform-billing-form-row">
          <label>Subscription starts<input type="datetime-local" value={assignmentStartsAt} onChange={event => setAssignmentStartsAt(event.target.value)} required /></label>
          <label>Billing period starts<input type="datetime-local" value={assignmentPeriodStart} onChange={event => setAssignmentPeriodStart(event.target.value)} required /></label>
          <label>Billing period ends<input type="datetime-local" value={assignmentPeriodEnd} onChange={event => setAssignmentPeriodEnd(event.target.value)} required /></label>
        </div>
        <label>Reason for assignment<textarea value={assignmentReason} onChange={event => setAssignmentReason(event.target.value)} minLength={3} maxLength={500} rows={2} required /></label>
        <button className="workspace-primary" type="submit" disabled={saving || !schools.some(school => !school.subscription) || !plans.some(plan => plan.versions.some(version => version.status === "active" && version.amount !== null))}><CheckCircle2 size={15}/> Assign subscription</button>
      </form>
    </section>
    <section className="workspace-card platform-billing-card">
      <div className="workspace-card-heading"><div><h2>Issue a platform invoice</h2><p>Creates an invoice for the subscription's current billing period. Tax is entered explicitly; no tax rate or tax treatment is assumed.</p></div></div>
      <form className="platform-billing-form" onSubmit={issueSubscriptionInvoice}>
        <label>Active school subscription<select value={invoiceSubscriptionId} onChange={event => setInvoiceSubscriptionId(event.target.value)} required>
          <option value="">Choose a subscription</option>
          {schools.filter(school => school.subscription?.status === "active" && school.subscription.periodStart && school.subscription.periodEnd).map(school =>
            <option key={school.subscription!.id} value={school.subscription!.id}>{school.schoolName} · {school.subscription!.planName} · {formatDate(school.subscription!.periodStart)} – {formatDate(school.subscription!.periodEnd)}</option>
          )}
        </select></label>
        <div className="platform-billing-form-row">
          <label>Invoice due date<input type="datetime-local" value={invoiceDueAt} onChange={event => setInvoiceDueAt(event.target.value)} required /></label>
          <label>Tax amount (explicit)<input type="number" value={invoiceTaxAmount} onChange={event => setInvoiceTaxAmount(event.target.value)} min="0" step="0.01" placeholder="Enter approved amount" required /></label>
        </div>
        <label>Reason / approval reference<textarea value={invoiceReason} onChange={event => setInvoiceReason(event.target.value)} minLength={3} maxLength={500} rows={2} required /></label>
        <button className="workspace-primary" type="submit" disabled={saving || !schools.some(school => school.subscription?.status === "active" && school.subscription.periodStart && school.subscription.periodEnd)}><ReceiptText size={15}/> Issue invoice</button>
      </form>
    </section>
    <section className="workspace-card platform-billing-card">
      <div className="workspace-card-heading"><div><h2>Record a manual payment</h2><p>Founder-confirmed payment evidence only. This records what was received; it does not initiate or independently verify a bank or mobile-money transfer. Partial payments are supported.</p></div></div>
      <form className="platform-billing-form" onSubmit={confirmSubscriptionPayment}>
        <label>Outstanding invoice<select value={paymentInvoiceId} onChange={event => {
          const invoice = invoices.find(row => row.id === event.target.value);
          setPaymentInvoiceId(event.target.value); setPaymentCurrency(invoice?.currency ?? "");
        }} required>
          <option value="">Choose an invoice</option>
          {invoices.filter(invoice => invoice.outstanding > 0 && ["issued", "partially_paid", "overdue"].includes(invoice.status)).map(invoice =>
            <option key={invoice.id} value={invoice.id}>{invoice.invoiceNumber} · {invoice.schoolName} · outstanding {formatAmount(invoice.outstanding, invoice.currency)}</option>
          )}
        </select></label>
        <div className="platform-billing-form-row">
          <label>Amount received<input type="number" value={paymentAmount} onChange={event => setPaymentAmount(event.target.value)} min="0.01" step="0.01" required /></label>
          <label>Currency<input value={paymentCurrency} readOnly aria-readonly="true" /></label>
          <label>Date received<input type="datetime-local" value={paymentReceivedAt} onChange={event => setPaymentReceivedAt(event.target.value)} required /></label>
        </div>
        <label>Payment reference<input value={paymentReference} onChange={event => setPaymentReference(event.target.value)} maxLength={160} placeholder="Bank / mobile-money / receipt reference" required /></label>
        <label>Confirmation reason<textarea value={paymentReason} onChange={event => setPaymentReason(event.target.value)} minLength={3} maxLength={500} rows={2} required /></label>
        <button className="workspace-primary" type="submit" disabled={saving || !invoices.some(invoice => invoice.outstanding > 0)}><CheckCircle2 size={15}/> Confirm manual payment</button>
      </form>
    </section>
    <section className="workspace-card platform-billing-card">
      <div className="workspace-card-heading"><div><h2>Platform invoices</h2><p>Issued invoice snapshots and manually recorded payment evidence.</p></div><button className="workspace-secondary" type="button" onClick={() => setRefreshKey(value => value + 1)}><RefreshCw size={15}/> Refresh</button></div>
      {invoices.length ? <div className="platform-billing-school-list">{invoices.map(invoice =>
        <article className="platform-billing-school-row" key={invoice.id}>
          <div><strong>{invoice.invoiceNumber}</strong><small>{invoice.schoolName} · {formatDate(invoice.billingPeriodStart)} – {formatDate(invoice.billingPeriodEnd)}</small></div>
          <div className="platform-billing-school-plan"><span>{formatAmount(invoice.total, invoice.currency)}</span><small>{invoice.status.replaceAll("_", " ")} · paid {formatAmount(invoice.paidTotal, invoice.currency)} · due {formatAmount(invoice.outstanding, invoice.currency)}</small><small>Due {formatDate(invoice.dueAt)}</small></div>
          {invoice.payments.length > 0 && <small>{invoice.payments.map(payment => `${payment.reference || "No reference"} · ${formatAmount(payment.amount, payment.currency)} · ${formatDate(payment.receivedAt)}`).join(" | ")}</small>}
        </article>
      )}</div> : <p>No platform invoices have been issued.</p>}
    </section>
    <div className="platform-billing-admin-grid">
      <section className="workspace-card platform-billing-card">
        <div className="workspace-card-heading"><div><h2>Create a plan</h2><p>New plans begin as drafts. No price or school access is created.</p></div></div>
        <form className="platform-billing-form" onSubmit={createPlan}>
          <label>Plan code<input value={planCode} onChange={event => setPlanCode(event.target.value)} placeholder="e.g. starter" pattern="[a-z0-9][a-z0-9_-]{1,47}" required /></label>
          <label>Display name<input value={planName} onChange={event => setPlanName(event.target.value)} placeholder="Plan name" minLength={2} maxLength={100} required /></label>
          <label>Description<input value={planDescription} onChange={event => setPlanDescription(event.target.value)} placeholder="Optional description" maxLength={1000}/></label>
          <button className="workspace-primary" type="submit" disabled={saving}><Plus size={15}/> Create draft plan</button>
        </form>
      </section>
      <section className="workspace-card platform-billing-card">
        <div className="workspace-card-heading"><div><h2>Add plan version</h2><p>Enter commercial terms deliberately. Leave price blank to keep the version unpriced and unactivatable.</p></div></div>
        <form className="platform-billing-form" onSubmit={createVersion}>
          <label>Plan<select value={selectedPlanId} onChange={event => setSelectedPlanId(event.target.value)} required><option value="">Choose a plan</option>{plans.map(plan => <option key={plan.id} value={plan.id}>{plan.name} · {plan.status}</option>)}</select></label>
          <div className="platform-billing-form-row"><label>Currency<input value={currency} onChange={event => setCurrency(event.target.value.toUpperCase())} placeholder="MWK" maxLength={3} minLength={3} required /></label><label>Price<input type="number" value={amount} onChange={event => setAmount(event.target.value)} placeholder="Leave blank" min="0" step="0.01" /></label></div>
          <label>Billing interval<select value={billingInterval} onChange={event => setBillingInterval(event.target.value)} required><option value="">Choose interval</option><option value="monthly">Monthly</option><option value="termly">Termly</option><option value="annual">Annual</option></select></label>
          <label>Feature entitlements (JSON)<textarea value={entitlementsText} onChange={event => setEntitlementsText(event.target.value)} rows={3} spellCheck={false}/></label>
          <label>Usage limits (JSON)<textarea value={limitsText} onChange={event => setLimitsText(event.target.value)} rows={3} spellCheck={false}/></label>
          <button className="workspace-primary" type="submit" disabled={saving || !plans.length}><Plus size={15}/> Save draft version</button>
        </form>
      </section>
    </div>
    <section className="workspace-card platform-billing-card">
      <div className="workspace-card-heading"><div><h2>Plan catalogue</h2><p>Activate only after the price and billing interval have been reviewed and approved.</p></div></div>
      {plans.length ? <div className="platform-billing-plan-list">{plans.map(plan => <article key={plan.id}>
        <div className="platform-billing-plan"><div><strong>{plan.name}</strong><small>{plan.code} · {plan.description || "No description"}</small></div><span className={`platform-billing-status status-${plan.status}`}>{plan.status}</span></div>
        {plan.versions.map(version => <div className="platform-billing-version" key={version.id}><div><strong>Version {version.version}</strong><small>{formatAmount(version.amount, version.currency)} · {version.billingInterval} · {version.status}</small></div>{version.status === "draft" && version.amount !== null && <button className="workspace-secondary" disabled={saving || !effectiveFrom} onClick={() => void activateVersion(version.id)}><CheckCircle2 size={14}/> Activate</button>}</div>)}
      </article>)}</div> : <div className="platform-billing-empty"><ShieldCheck size={22}/><strong>No plans configured</strong><p>Create a draft plan to begin configuring the subscription catalogue.</p></div>}
      <div className="platform-billing-effective"><label>Effective date and time for plan activation<input type="datetime-local" value={effectiveFrom} onChange={event => setEffectiveFrom(event.target.value)}/></label></div>
    </section>
  </div>;
}
