import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { Building2, CircleDollarSign, RefreshCw, ShieldCheck, LogOut } from "lucide-react";
import "./platform-billing.css";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");
type School = { id: string; name: string; status: string; students?: Array<{ count: number }> };
type Subscription = {
  id: string; school_id: string; plan_code: string; plan_version: number;
  student_band_code: string; student_count_snapshot: number; base_amount: number;
  billing_period: string; total_amount: number; implementation_fee_due: number;
  status: string; starts_at: string | null; ends_at: string | null; trial_ends_at: string | null;
  schools?: { name?: string } | Array<{ name?: string }>;
  school_subscription_addons?: Array<{ id: string; addon_code: string; status: string; total_amount: number | null }>;
};
type Props = { session: Session; currentUserId: string; onSignOut: () => void; signingOut: boolean };
type AdminUser = { userId: string; email: string; displayName: string; accountStatus: string; platformStatus: string; grantedAt: string | null; reason: string | null };
type AdminEvent = { id: string; subject_user_id: string; actor_user_id: string | null; event_type: string; reason: string; created_at: string };
type BillingEvent = { id: string; school_id: string; subscription_id: string | null; actor_user_id: string | null; event_type: string; metadata: Record<string, unknown>; created_at: string };
const money = (value: number | null | undefined) => value == null ? "Usage-priced" : new Intl.NumberFormat("en-MW", { style: "currency", currency: "MWK", maximumFractionDigits: 0 }).format(value);
const today = () => new Date().toISOString().slice(0, 10);
const isoDate = (value: string) => new Date(value + "T00:00:00.000Z").toISOString();
const schoolName = (row: Subscription) => Array.isArray(row.schools) ? row.schools[0]?.name || row.school_id : row.schools?.name || row.school_id;

export default function PlatformBillingWorkspace({ session, currentUserId, onSignOut, signingOut }: Props) {
  const [schools, setSchools] = useState<School[]>([]);
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [schoolId, setSchoolId] = useState("");
  const [planCode, setPlanCode] = useState("basic");
  const [billingPeriod, setBillingPeriod] = useState("term");
  const [status, setStatus] = useState("pending");
  const [startsAt, setStartsAt] = useState(today());
  const [trialEndsAt, setTrialEndsAt] = useState("");
  const [implementationFee, setImplementationFee] = useState("200000");
  const [waiveFee, setWaiveFee] = useState(false);
  const [waiverReason, setWaiverReason] = useState("");
  const [reason, setReason] = useState("");
  const [addonSubscriptionId, setAddonSubscriptionId] = useState("");
  const [addonCode, setAddonCode] = useState("parent_portal");
  const [addonQuantity, setAddonQuantity] = useState("1");
  const [addonStatus, setAddonStatus] = useState("pending");
  const [addonStartsAt, setAddonStartsAt] = useState(today());
  const [providerCost, setProviderCost] = useState("");
  const [addonReason, setAddonReason] = useState("");
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>([]);
  const [adminEvents, setAdminEvents] = useState<AdminEvent[]>([]);
  const [adminSearch, setAdminSearch] = useState("");
  const [adminTarget, setAdminTarget] = useState("");
  const [adminReason, setAdminReason] = useState("");
  const [adminBusy, setAdminBusy] = useState(false);
  const [lifecycleReason, setLifecycleReason] = useState("");
  const [historySchoolId, setHistorySchoolId] = useState("");
  const [billingEvents, setBillingEvents] = useState<BillingEvent[]>([]);
  const [historyOffset, setHistoryOffset] = useState(0);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [expiryBusy, setExpiryBusy] = useState(false);

  const activeSchools = useMemo(() => schools.filter((school) => school.status === "active"), [schools]);

  async function loadData() {
    setLoading(true); setError("");
    try {
      const headers = { Authorization: `Bearer ${session.access_token}` };
      const [schoolResponse, subscriptionResponse] = await Promise.all([
        fetch(`${API_URL}/api/v1/platform/billing/schools`, { headers, cache: "no-store" }),
        fetch(`${API_URL}/api/v1/platform/billing/subscriptions?limit=100&offset=0`, { headers, cache: "no-store" }),
      ]);
      if (!schoolResponse.ok || !subscriptionResponse.ok) throw new Error("The billing workspace could not load its school or subscription records.");
      const schoolBody = await schoolResponse.json() as { data?: School[] };
      const subscriptionBody = await subscriptionResponse.json() as { data?: Subscription[] };
      if (!Array.isArray(schoolBody.data) || !Array.isArray(subscriptionBody.data)) throw new Error("The billing API returned an incomplete response.");
      setSchools(schoolBody.data); setSubscriptions(subscriptionBody.data);
      if (!schoolId && schoolBody.data.length) setSchoolId(schoolBody.data[0].id);
      if (!historySchoolId && schoolBody.data.length) setHistorySchoolId(schoolBody.data[0].id);
      if (!addonSubscriptionId && subscriptionBody.data.length) setAddonSubscriptionId(subscriptionBody.data[0].id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load billing records.");
    } finally { setLoading(false); }
  }

  useEffect(() => { void loadData(); void loadAdministrators("").catch((e) => setError(e instanceof Error ? e.message : "Administrator directory unavailable.")); }, [session.access_token]);

  async function loadBillingHistory(school = historySchoolId, offset = 0, append = false) {
    if (!school) { setBillingEvents([]); setHistoryHasMore(false); return; }
    setHistoryLoading(true);
    try {
      const params = new URLSearchParams({ schoolId: school, limit: "50", offset: String(offset) });
      const response = await fetch(API_URL + "/api/v1/platform/billing/history?" + params.toString(), {
        headers: { Authorization: "Bearer " + session.access_token }, cache: "no-store",
      });
      if (!response.ok) throw new Error("Billing history could not be loaded.");
      const body = await response.json() as { data?: BillingEvent[]; pagination?: { count?: number } };
      if (!Array.isArray(body.data)) throw new Error("Billing history response was incomplete.");
      setBillingEvents((current) => append ? [...current, ...body.data!] : body.data!);
      setHistoryOffset(offset + body.data.length);
      setHistoryHasMore(body.data.length === 50);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Billing history could not be loaded.");
    } finally { setHistoryLoading(false); }
  }

  useEffect(() => {
    if (historySchoolId) { setBillingEvents([]); setHistoryOffset(0); void loadBillingHistory(historySchoolId, 0, false); }
  }, [historySchoolId, session.access_token]);

  async function processDueSubscriptions() {
    if (!window.confirm("Process all subscriptions whose paid or trial periods have ended? This changes subscription status and records system expiry events. It does not collect or refund payments.")) return;
    setExpiryBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(API_URL + "/api/v1/platform/billing/subscriptions/expire-due", {
        method: "POST", headers: { Authorization: "Bearer " + session.access_token },
      });
      const body = await response.json() as { data?: { expiredCount?: number }; message?: string };
      if (!response.ok) throw new Error(body.message || "Expiry processing failed.");
      setNotice((body.data?.expiredCount ?? 0) + " subscription(s) moved to expired status.");
      await loadData();
      await loadBillingHistory(historySchoolId, 0, false);
    } catch (e) { setError(e instanceof Error ? e.message : "Expiry processing failed."); }
    finally { setExpiryBusy(false); }
  }

  async function loadAdministrators(search = adminSearch) {
    const response = await fetch(API_URL + "/api/v1/platform/administrators?search=" + encodeURIComponent(search), { headers: { Authorization: "Bearer " + session.access_token }, cache: "no-store" });
    if (!response.ok) throw new Error("Platform administrator records could not be loaded.");
    const body = await response.json() as { data?: { users?: AdminUser[]; events?: AdminEvent[] } };
    if (!Array.isArray(body.data?.users) || !Array.isArray(body.data?.events)) throw new Error("The administrator directory response was incomplete.");
    setAdminUsers(body.data.users); setAdminEvents(body.data.events);
  }

  async function changeAdministratorAccess(action: "grant" | "revoke", userId: string) {
    const target = adminUsers.find((user) => user.userId === userId);
    if (!target) return;
    const label = target.email || target.userId;
    const prompt = action === "grant" ? "Grant global platform administrator access to " + label + "?" : "Revoke global platform administrator access from " + label + "? Access will be removed immediately."; 
    if (!window.confirm(prompt)) return;
    setAdminBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(API_URL + "/api/v1/platform/administrators/" + action, { method: "POST", headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" }, body: JSON.stringify({ userId, reason: adminReason }) });
      const body = await response.json() as { message?: string };
      if (!response.ok) throw new Error(body.message || "Administrator access update failed.");
      setNotice("Platform administrator access " + (action === "grant" ? "granted" : "revoked") + " for " + label + ".");
      setAdminReason(""); setAdminTarget(""); await loadAdministrators();
    } catch (e) { setError(e instanceof Error ? e.message : "Administrator access update failed."); }
    finally { setAdminBusy(false); }
  }
  async function submitSubscription(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const existing = subscriptions.find((row) => row.school_id === schoolId && ["active", "trialing", "past_due", "suspended"].includes(row.status));
    const actionText = existing
      ? `This will cancel the current ${existing.plan_code} subscription for ${schoolName(existing)} and replace it with the selected plan.`
      : status === "active"
        ? "This will activate the selected plan immediately and grant its included feature entitlements."
        : "This will create the selected subscription record with the chosen initial status.";
    if (!window.confirm(`${actionText} Continue only if the agreement or trial has been approved.`)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/platform/billing/subscriptions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          schoolId, planCode, billingPeriod, status, startsAt: isoDate(startsAt), endsAt: null,
          trialEndsAt: status === "trialing" && trialEndsAt ? isoDate(trialEndsAt) : null,
          implementationFee: Number(implementationFee), waiveImplementationFee: waiveFee,
          waiverReason: waiveFee ? waiverReason : "", reason,
        }),
      });
      const body = await response.json() as { data?: { subscriptionId: string }; message?: string };
      if (!response.ok) throw new Error(body.message || "Subscription assignment was rejected.");
      setNotice(`Subscription assigned: ${body.data?.subscriptionId}`);
      setReason(""); setTrialEndsAt(""); setWaiverReason(""); await loadData();
    } catch (e) { setError(e instanceof Error ? e.message : "Subscription assignment failed."); }
    finally { setBusy(false); }
  }

  async function transitionSubscription(subscription: Subscription, action: "suspend" | "resume" | "cancel" | "renew") {
    if (lifecycleReason.trim().length < 3) { setError("Enter a reason of at least 3 characters before changing a subscription."); return; }
    const warning = action === "cancel" ? "This will cancel the subscription immediately and remove its feature access."
      : action === "suspend" ? "This will suspend access to the school subscription features."
      : action === "resume" ? "This will restore access if the subscription period has not expired."
      : "This records a renewal and extends the period; it does not collect payment.";
    if (!window.confirm(warning + " Continue?")) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(API_URL + "/api/v1/platform/billing/subscriptions/" + subscription.id + "/lifecycle", {
        method: "POST",
        headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" },
        body: JSON.stringify({ action, reason: lifecycleReason.trim() }),
      });
      const body = await response.json() as { message?: string };
      if (!response.ok) throw new Error(body.message || "Subscription lifecycle update failed.");
      setNotice("Subscription " + action + " action recorded for " + schoolName(subscription) + ".");
      setLifecycleReason(""); await loadData();
    } catch (e) { setError(e instanceof Error ? e.message : "Subscription lifecycle update failed."); }
    finally { setBusy(false); }
  }
  async function submitAddon(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/platform/billing/subscriptions/${addonSubscriptionId}/addons`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          addonCode, quantity: Number(addonQuantity), status: addonStatus,
          startsAt: isoDate(addonStartsAt), endsAt: null,
          providerCost: addonCode === "sms_bundle" ? Number(providerCost) : null,
          reason: addonReason,
        }),
      });
      const body = await response.json() as { data?: { addonId: string }; message?: string };
      if (!response.ok) throw new Error(body.message || "Add-on assignment was rejected.");
      setNotice(`Add-on assigned: ${body.data?.addonId}`);
      setAddonReason(""); setProviderCost(""); await loadData();
    } catch (e) { setError(e instanceof Error ? e.message : "Add-on assignment failed."); }
    finally { setBusy(false); }
  }

  return <main className="platform-billing-page">
    <header className="platform-billing-header">
      <div className="platform-brand"><span><GraduationCapIcon /></span><div><strong>EduManager</strong><small>Platform administration</small></div></div>
      <div className="platform-header-actions"><span><ShieldCheck size={15}/> Restricted administrator workspace</span><button onClick={onSignOut} disabled={signingOut}><LogOut size={15}/> {signingOut ? "Signing out…" : "Sign out"}</button></div>
    </header>
    <section className="platform-billing-intro">
      <div><span className="platform-eyebrow">COMMERCIAL OPERATIONS</span><h1>Subscriptions & billing</h1><p>Review school subscriptions, assign approved plans and manage optional add-ons. All changes are recorded against your administrator account.</p></div>
      <button className="platform-refresh" onClick={() => void loadData()} disabled={loading || busy}><RefreshCw size={15}/> Refresh records</button>\n      <button className="platform-refresh" onClick={() => void processDueSubscriptions()} disabled={expiryBusy || loading || busy}>{expiryBusy ? "Processing expiries…" : "Process due expiries"}</button>
    </section>
    {error && <div className="platform-alert error" role="alert">{error}</div>}
    {notice && <div className="platform-alert success" role="status">{notice}</div>}
    <section className="platform-summary-grid">
      <article><span>Active schools</span><strong>{activeSchools.length}</strong><small>Available for plan assignment</small></article>
      <article><span>Subscription records</span><strong>{subscriptions.length}</strong><small>Current and historical records</small></article>
      <article><span>Active subscriptions</span><strong>{subscriptions.filter((row) => row.status === "active").length}</strong><small>Not a payment or settlement count</small></article>
    </section>
    <section className="platform-billing-grid">
      <article className="platform-panel">
        <div className="platform-panel-heading"><span className="platform-panel-icon"><Building2 size={18}/></span><div><h2>Assign a school plan</h2><p>Use only after an approved agreement or trial decision.</p></div></div>
        <form onSubmit={submitSubscription} className="platform-form">
          <label>School<select required value={schoolId} onChange={(e) => setSchoolId(e.target.value)}><option value="">Select an active school</option>{activeSchools.map((school) => <option key={school.id} value={school.id}>{school.name} · {school.students?.[0]?.count ?? 0} active students</option>)}</select></label>
          <div className="platform-form-row"><label>Plan<select value={planCode} onChange={(e) => setPlanCode(e.target.value)}><option value="basic">Basic</option><option value="standard">Standard</option><option value="premium">Premium</option></select></label><label>Billing period<select value={billingPeriod} onChange={(e) => setBillingPeriod(e.target.value)}><option value="term">Per term</option><option value="annual">Annual · 10% discount</option></select></label></div>
          <div className="platform-form-row"><label>Initial status<select value={status} onChange={(e) => setStatus(e.target.value)}><option value="pending">Pending · not entitled</option><option value="active">Active · approved</option><option value="trialing">Trial · temporary access</option></select></label><label>Start date<input type="date" required value={startsAt} onChange={(e) => setStartsAt(e.target.value)}/></label></div>
          {status === "trialing" && <label>Trial end date<input type="date" required value={trialEndsAt} onChange={(e) => setTrialEndsAt(e.target.value)}/></label>}
          <label>Implementation fee (MWK)<input type="number" min="150000" max="250000" step="1000" required value={implementationFee} onChange={(e) => setImplementationFee(e.target.value)}/></label>
          <label className="platform-checkbox"><input type="checkbox" checked={waiveFee} onChange={(e) => setWaiveFee(e.target.checked)}/> Waive implementation fee (requires recorded approval)</label>
          {waiveFee && <label>Waiver reason<input required value={waiverReason} onChange={(e) => setWaiverReason(e.target.value)} maxLength={500}/></label>}
          <label>Assignment reason<textarea required value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={500} placeholder="Agreement reference, trial approval or commercial decision"/></label>
          <button className="platform-primary-button" type="submit" disabled={busy || loading || !schoolId}>{busy ? "Saving…" : "Assign plan"}</button>
        </form>
        <p className="platform-caution">Assignment records a contract snapshot. It does not issue an invoice, collect money or connect a payment provider.</p>
      </article>
      <article className="platform-panel">
        <div className="platform-panel-heading"><span className="platform-panel-icon"><CircleDollarSign size={18}/></span><div><h2>Assign an add-on</h2><p>Included features cannot be charged again.</p></div></div>
        <form onSubmit={submitAddon} className="platform-form">
          <label>Subscription<select required value={addonSubscriptionId} onChange={(e) => setAddonSubscriptionId(e.target.value)}><option value="">Select a subscription</option>{subscriptions.filter((row) => ["pending", "active", "trialing"].includes(row.status)).map((row) => <option key={row.id} value={row.id}>{schoolName(row)} · {row.plan_code} · {row.status}</option>)}</select></label>
          <div className="platform-form-row"><label>Add-on<select value={addonCode} onChange={(e) => setAddonCode(e.target.value)}><option value="parent_portal">Parent portal</option><option value="mobile_money_collection">Mobile money collection</option><option value="additional_campus">Additional campus</option><option value="staff_training">Additional staff training</option><option value="sms_bundle">SMS bundle</option></select></label><label>Quantity<input type="number" min="1" max="100" value={addonQuantity} onChange={(e) => setAddonQuantity(e.target.value)} required/></label></div>
          <div className="platform-form-row"><label>Status<select value={addonStatus} onChange={(e) => setAddonStatus(e.target.value)}><option value="pending">Pending</option><option value="active">Active</option></select></label><label>Start date<input type="date" required value={addonStartsAt} onChange={(e) => setAddonStartsAt(e.target.value)}/></label></div>
          {addonCode === "sms_bundle" && <label>Verified provider cost per unit (MWK)<input type="number" min="0.01" step="0.01" required value={providerCost} onChange={(e) => setProviderCost(e.target.value)}/></label>}
          <label>Assignment reason<textarea required value={addonReason} onChange={(e) => setAddonReason(e.target.value)} minLength={3} maxLength={500} placeholder="Verified quote or approved add-on request"/></label>
          <button className="platform-primary-button" type="submit" disabled={busy || loading || !addonSubscriptionId}>{busy ? "Saving…" : "Assign add-on"}</button>
        </form>
        <p className="platform-caution">SMS price is calculated from verified provider cost plus the configured 20% markup. Fixed recurring add-ons follow annual discount rules.</p>
      </article>
    </section>
    <section className="platform-panel platform-admin-panel">
      <div className="platform-panel-heading"><span className="platform-panel-icon"><ShieldCheck size={18}/></span><div><h2>Platform administrator access</h2><p>Grant or revoke global access for verified EduManager accounts. Changes are audited.</p></div></div>
      <form className="platform-admin-search" onSubmit={(event) => { event.preventDefault(); void loadAdministrators().catch((e) => setError(e instanceof Error ? e.message : "Search failed.")); }}>
        <input aria-label="Search accounts" value={adminSearch} onChange={(e) => setAdminSearch(e.target.value)} placeholder="Search by name, email or exact user ID"/>
        <button type="submit" disabled={adminBusy}>Search accounts</button>
      </form>
      <div className="platform-admin-action">
        <label>Selected account<select value={adminTarget} onChange={(e) => setAdminTarget(e.target.value)}><option value="">Choose an account</option>{adminUsers.map((user) => <option key={user.userId} value={user.userId}>{user.email || user.userId} · {user.platformStatus}</option>)}</select></label>
        <label>Reason for access change<input value={adminReason} onChange={(e) => setAdminReason(e.target.value)} minLength={3} maxLength={500} placeholder="Approval reference and business reason"/></label>
        <div className="platform-admin-buttons">
          <button type="button" disabled={adminBusy || !adminTarget || adminReason.trim().length < 3 || adminUsers.find((u) => u.userId === adminTarget)?.platformStatus === "active"} onClick={() => void changeAdministratorAccess("grant", adminTarget)}>Grant administrator</button>
          <button type="button" className="platform-danger-button" disabled={adminBusy || !adminTarget || adminReason.trim().length < 3 || adminUsers.find((u) => u.userId === adminTarget)?.platformStatus !== "active" || adminTarget === currentUserId} onClick={() => void changeAdministratorAccess("revoke", adminTarget)}>Revoke administrator</button>
        </div>
      </div>
      <div className="platform-table-wrap"><table><thead><tr><th>ACCOUNT</th><th>USER ID</th><th>PLATFORM ACCESS</th><th>GRANTED</th></tr></thead><tbody>{adminUsers.map((user) => <tr key={user.userId}><td><strong>{user.displayName || "Unnamed account"}</strong><small>{user.email || "No email returned"}</small></td><td><small>{user.userId}</small></td><td><span className={"platform-status " + (user.platformStatus === "active" ? "active" : user.platformStatus === "revoked" ? "suspended" : "")}>{user.platformStatus.replace("_", " ")}</span></td><td>{user.grantedAt ? new Date(user.grantedAt).toLocaleDateString() : "—"}</td></tr>)}</tbody></table></div>
      <div className="platform-audit-heading"><h3>Recent administrator audit events</h3><span>Latest 100</span></div>
      {adminEvents.length ? <div className="platform-audit-list">{adminEvents.slice(0, 30).map((event) => <article key={event.id}><span className={"platform-audit-dot " + event.event_type}/><div><strong>{event.event_type === "granted" ? "Administrator access granted" : "Administrator access revoked"}</strong><small>Account {event.subject_user_id} · Actor {event.actor_user_id || "system/bootstrap"}</small><p>{event.reason}</p></div><time>{new Date(event.created_at).toLocaleString()}</time></article>)}</div> : <div className="platform-empty">No administrator access changes have been recorded.</div>}
      <p className="platform-caution">For safety, this screen cannot revoke your own administrator access. The first platform administrator must be provisioned separately through the documented one-time bootstrap procedure.</p>
    </section>
    <section className="platform-panel platform-subscriptions-panel">
      <div className="platform-panel-heading"><span className="platform-panel-icon"><CircleDollarSign size={18}/></span><div><h2>Subscription register</h2><p>Server-loaded contract and add-on snapshots. Select refresh after a change.</p></div></div>
      <label className="platform-lifecycle-reason">Reason for lifecycle change<input value={lifecycleReason} onChange={(e) => setLifecycleReason(e.target.value)} minLength={3} maxLength={500} placeholder="Reason for suspension, renewal, cancellation or restoration"/></label>
      {loading ? <div className="platform-empty">Loading subscription records…</div> : subscriptions.length === 0 ? <div className="platform-empty">No school subscriptions have been created.</div> : <div className="platform-table-wrap"><table><thead><tr><th>SCHOOL</th><th>PLAN</th><th>STUDENTS</th><th>PERIOD</th><th>SUBSCRIPTION TOTAL</th><th>STATUS</th><th>ADD-ONS</th><th>LIFECYCLE</th></tr></thead><tbody>{subscriptions.map((row) => <tr key={row.id}><td><strong>{schoolName(row)}</strong><small>{row.id}</small></td><td>{row.plan_code} · v{row.plan_version}<small>{row.student_band_code}</small></td><td>{row.student_count_snapshot}</td><td>{row.billing_period}</td><td>{money(row.total_amount)}<small>Setup due: {money(row.implementation_fee_due)}</small></td><td><span className={`platform-status ${row.status}`}>{row.status}</span></td><td>{row.school_subscription_addons?.length ? row.school_subscription_addons.map((addon) => <small key={addon.id}>{addon.addon_code} · {addon.status} · {money(addon.total_amount)}</small>) : "—"}</td><td><div className="platform-lifecycle-actions">{["active","trialing","past_due"].includes(row.status) && <button type="button" disabled={busy || lifecycleReason.trim().length < 3} onClick={() => void transitionSubscription(row,"suspend")}>Suspend</button>}{row.status === "suspended" && <button type="button" disabled={busy || lifecycleReason.trim().length < 3} onClick={() => void transitionSubscription(row,"resume")}>Resume</button>}{["pending","trialing","active","past_due","suspended"].includes(row.status) && <button type="button" className="platform-danger-button" disabled={busy || lifecycleReason.trim().length < 3} onClick={() => void transitionSubscription(row,"cancel")}>Cancel</button>}{(["past_due","expired"].includes(row.status) || (["active","suspended"].includes(row.status) && !!row.ends_at && Date.parse(row.ends_at) <= Date.now())) && <button type="button" disabled={busy || lifecycleReason.trim().length < 3} onClick={() => void transitionSubscription(row,"renew")}>Renew</button>}</div></td></tr>)}</tbody></table></div>}
    </section>
    <section className="platform-panel platform-history-panel">
      <div className="platform-panel-heading"><span className="platform-panel-icon"><RefreshCw size={18}/></span><div><h2>School billing history</h2><p>Immutable record of contract changes. These events do not confirm payment settlement.</p></div></div>
      <label className="platform-history-filter">School<select value={historySchoolId} onChange={(e) => setHistorySchoolId(e.target.value)}><option value="">Select a school</option>{schools.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}</select></label>
      {historyLoading && billingEvents.length === 0 ? <div className="platform-empty">Loading billing history…</div>
        : billingEvents.length === 0 ? <div className="platform-empty">No billing events have been recorded for this school.</div>
        : <div className="platform-history-list">{billingEvents.map((event) => {
          const metadata = event.metadata || {};
          const label = event.event_type.replace(/^subscription\./,"").replaceAll("_"," ").replace(/\b\w/g,(letter) => letter.toUpperCase());
          const reason = typeof metadata.reason === "string" ? metadata.reason : "No reason recorded";
          const previous = typeof metadata.previous_status === "string" ? metadata.previous_status : "";
          const next = typeof metadata.new_status === "string" ? metadata.new_status : "";
          return <article key={event.id}><div className="platform-history-event"><strong>{label}</strong><small>{event.subscription_id ? "Subscription " + event.subscription_id : "School event"} · Actor {event.actor_user_id || "System"}</small><p>{reason}</p>{(previous || next) && <span className="platform-history-transition">{previous || "—"} → {next || "—"}</span>}</div><time>{new Date(event.created_at).toLocaleString()}</time></article>;
        })}</div>}
      {historyHasMore && <button type="button" className="platform-history-more" disabled={historyLoading} onClick={() => void loadBillingHistory(historySchoolId, historyOffset, true)}>{historyLoading ? "Loading…" : "Load older events"}</button>}
    </section>
    <footer className="platform-billing-footer">Signed in as {session.user.email || session.user.id}. Access is controlled by the server-side platform administrator assignment.</footer>
  </main>;
}

function GraduationCapIcon() { return <span className="platform-cap">ED</span>; }
