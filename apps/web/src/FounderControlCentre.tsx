import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import type { SchoolMembership } from "./SchoolWorkspace";
import { Activity, Building2, LayoutDashboard, LogOut, RefreshCw, ShieldCheck, Users, Server, ChevronRight, LifeBuoy } from "lucide-react";
import PlatformBilling from "./PlatformBilling";
import FounderSupport from "./FounderSupport";
import "./founder-control-centre.css";
import { Select } from "./SearchableSelect";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");

type Section = "overview" | "schools" | "users" | "audit" | "support" | "security" | "health";
type Health = { status: string; service: string; timestamp: string };
type Overview = { schoolsTotal: number; schoolsActive: number; usersTotal: number; usersActive: number; membershipsActive: number; studentsTotal: number; subscriptionsActive: number; subscriptionsTrialing: number; auditEventsLast30Days: number };
type PlatformUser = { userId: string; fullName: string | null; email: string; status: string; createdAt: string; memberships: Array<{ schoolId: string; schoolName: string; role: string; status: string }> };
type PlatformAuditEvent = { id: string; schoolId: string | null; schoolName: string | null; actorUserId: string | null; actorName: string | null; actorEmail: string | null; action: string; entityType: string; entityId: string | null; createdAt: string };
type PlatformSchool = { schoolId: string; schoolName: string; schoolNumber: string | null; schoolStatus: string; subscription: { id: string; status: string; periodStart: string | null; periodEnd: string | null; planName: string; planCode: string; currency: string; amount: number | null; billingInterval: string } | null };
type PlatformInvoice = { id: string; invoiceNumber: string; schoolId: string; schoolName: string; status: string; currency: string; total: number; paidTotal: number; outstanding: number; dueAt: string | null; issuedAt: string | null };

export default function FounderControlCentre({ session, schools, onSignOut, signingOut }: {
  session: Session; schools: SchoolMembership[]; onSignOut: () => void; signingOut: boolean;
}) {
  const [section, setSection] = useState<Section>("overview");
  const [selectedSchoolId, setSelectedSchoolId] = useState(schools[0]?.id ?? "");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [overviewError, setOverviewError] = useState("");
  const [users, setUsers] = useState<PlatformUser[]>([]);
  const [userSearch, setUserSearch] = useState("");
  const [userOffset, setUserOffset] = useState(0);
  const [userHasMore, setUserHasMore] = useState(false);
  const [auditEvents, setAuditEvents] = useState<PlatformAuditEvent[]>([]);
  const [auditSearch, setAuditSearch] = useState("");
  const [auditOffset, setAuditOffset] = useState(0);
  const [auditHasMore, setAuditHasMore] = useState(false);
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [directoryError, setDirectoryError] = useState("");
  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState("");
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [platformSchools, setPlatformSchools] = useState<PlatformSchool[]>([]);
  const [platformInvoices, setPlatformInvoices] = useState<PlatformInvoice[]>([]);
  const [operationsError, setOperationsError] = useState("");
  const [schoolsLoadError, setSchoolsLoadError] = useState("");
  const [invoicesLoadError, setInvoicesLoadError] = useState("");
  const [operationsLoading, setOperationsLoading] = useState(true);

  function openSchoolWorkspace() {
    if (!selectedSchoolId) return;
    window.location.assign(`${window.location.origin}/?workspace=school&schoolId=${encodeURIComponent(selectedSchoolId)}`);
  }

  async function platformGet<T>(path: string): Promise<T> {
    const response = await fetch(`${API_URL}${path}`, {
      headers: { Authorization: `Bearer ${session.access_token}`, Accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) throw new Error(response.status === 403 ? "Founder access was denied." : "The platform request could not be completed.");
    const body = await response.json() as { data: T };
    return body.data;
  }

  async function loadOverview() {
    setOverviewError("");
    try { setOverview(await platformGet<Overview>("/api/v1/platform/control-centre/overview")); }
    catch (error) { setOverviewError(error instanceof Error ? error.message : "Unable to load platform overview."); }
  }

  async function loadUsers(search = userSearch, offset = 0, append = false) {
    setDirectoryLoading(true); setDirectoryError("");
    try {
      const params = new URLSearchParams({ limit: "50", offset: String(offset) });
      if (search.trim()) params.set("search", search.trim());
      const items = await platformGet<PlatformUser[]>(`/api/v1/platform/users?${params.toString()}`);
      setUsers(current => append ? [...current, ...items] : items);
      setUserOffset(offset + items.length);
      setUserHasMore(items.length === 50);
    } catch (error) { setDirectoryError(error instanceof Error ? error.message : "Unable to load platform users."); }
    finally { setDirectoryLoading(false); }
  }

  async function loadAudit(search = auditSearch, offset = 0, append = false) {
    setDirectoryLoading(true); setDirectoryError("");
    try {
      const params = new URLSearchParams({ limit: "50", offset: String(offset) });
      if (search.trim()) params.set("search", search.trim());
      const items = await platformGet<PlatformAuditEvent[]>(`/api/v1/platform/audit-events?${params.toString()}`);
      setAuditEvents(current => append ? [...current, ...items] : items);
      setAuditOffset(offset + items.length);
      setAuditHasMore(items.length === 50);
    } catch (error) { setDirectoryError(error instanceof Error ? error.message : "Unable to load platform audit events."); }
    finally { setDirectoryLoading(false); }
  }

  async function checkHealth() {
    setCheckingHealth(true);
    setHealthError("");
    try {
      const response = await fetch(`${API_URL}/health`, { cache: "no-store" });
      if (!response.ok) throw new Error("The API health check did not succeed.");
      const body = await response.json() as Health;
      if (body.status !== "ok" || body.service !== "edumanager-api") throw new Error("The API returned an unexpected health response.");
      setHealth(body);
    } catch (error) {
      setHealth(null);
      setHealthError(error instanceof Error ? error.message : "Unable to check API health.");
    } finally {
      setCheckingHealth(false);
    }
  }

  async function loadOperations() {
    setOperationsLoading(true);
    setOperationsError("");
    setSchoolsLoadError("");
    setInvoicesLoadError("");
    try {
      // Load each operational source independently so one endpoint failure does not
      // hide valid data from the other. Failed sources are cleared to avoid stale signals.
      const [schoolsResult, invoicesResult] = await Promise.allSettled([
        platformGet<PlatformSchool[]>("/api/v1/platform/subscriptions"),
        platformGet<PlatformInvoice[]>("/api/v1/platform/subscription-invoices"),
      ]);
      const errors: string[] = [];
      if (schoolsResult.status === "fulfilled") {
        setPlatformSchools(Array.isArray(schoolsResult.value) ? schoolsResult.value : []);
      } else {
        setPlatformSchools([]);
        const message = "School subscription data unavailable.";
        setSchoolsLoadError(message);
        errors.push(message);
      }
      if (invoicesResult.status === "fulfilled") {
        setPlatformInvoices(Array.isArray(invoicesResult.value) ? invoicesResult.value : []);
      } else {
        setPlatformInvoices([]);
        const message = "Platform invoice data unavailable.";
        setInvoicesLoadError(message);
        errors.push(message);
      }
      setOperationsError(errors.join(" "));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to load operational data.";
      setOperationsError(message);
      setSchoolsLoadError(message);
      setInvoicesLoadError(message);
    } finally {
      setOperationsLoading(false);
    }
  }

  useEffect(() => { void checkHealth(); void loadOverview(); void loadOperations(); void loadAudit("", 0, false); }, []);

  const outstandingInvoices = platformInvoices.filter(invoice => ["issued", "partially_paid", "overdue"].includes(invoice.status) && invoice.outstanding > 0);
  const overdueInvoices = platformInvoices.filter(invoice => ["issued", "partially_paid", "overdue"].includes(invoice.status) && invoice.outstanding > 0 && !!invoice.dueAt && new Date(invoice.dueAt).getTime() < Date.now());
  const formatInvoiceBalance = (invoice: PlatformInvoice) => `${invoice.currency || "Unknown currency"} ${invoice.outstanding.toLocaleString()}`;
  const outstandingByCurrency = outstandingInvoices.reduce<Record<string, number>>((totals, invoice) => {
    const currency = invoice.currency || "Unknown currency";
    totals[currency] = (totals[currency] ?? 0) + invoice.outstanding;
    return totals;
  }, {});
  const outstandingSummary = operationsLoading ? "Loading invoice exposure" : Object.entries(outstandingByCurrency)
    .map(([currency, amount]) => `${currency} ${amount.toLocaleString()}`)
    .join(" · ") || "No outstanding balance";

  const nav = [
    { id: "overview" as const, label: "Overview", icon: LayoutDashboard },
    { id: "schools" as const, label: "Schools & billing", icon: Building2 },
    { id: "users" as const, label: "Platform users", icon: Users },
    { id: "audit" as const, label: "Audit explorer", icon: Activity },
    { id: "support" as const, label: "Support & Issues", icon: LifeBuoy },
    { id: "security" as const, label: "Security & access", icon: ShieldCheck },
    { id: "health" as const, label: "System health", icon: Activity },
  ];

  return <div className="founder-shell">
    <aside className="founder-sidebar">
      <div className="founder-brand"><span className="founder-mark">E</span><span>edu<strong>manager</strong><small>FOUNDER CONTROL CENTRE</small></span></div>
      <div className="founder-identity"><span className="founder-avatar">F</span><span><strong>Platform Founder</strong><small>Global authority · TT-000</small></span><span className="founder-live-dot" /></div>
      <nav className="founder-nav" aria-label="Founder control centre">
        <span className="founder-nav-label">PLATFORM</span>
        {nav.map(({ id, label, icon: Icon }) => <button key={id} type="button" className={section === id ? "active" : ""} onClick={() => { setSection(id); if (id === "users") void loadUsers(); if (id === "audit") void loadAudit(); }}><Icon size={17}/><span>{label}</span><ChevronRight size={14}/></button>)}
      </nav>
      <div className="founder-sidebar-foot">
        <div className="founder-ghost-note"><ShieldCheck size={17}/><span><strong>Ghost access enabled</strong><small>Your owner/admin access stays active, but your profile is hidden from school staff directories.</small></span></div>
        <button className="founder-signout" onClick={onSignOut} disabled={signingOut}><LogOut size={16}/>{signingOut ? "Signing out…" : "Sign out"}</button>
      </div>
    </aside>
    <main className="founder-main">
      <header className="founder-topbar"><div><span>EDUMANAGER / PLATFORM</span><h1>{nav.find(item => item.id === section)?.label}</h1></div><div className="founder-top-actions">{schools.length > 0 && <><Select aria-label="Choose a school workspace" value={selectedSchoolId} onChange={event => setSelectedSchoolId(event.target.value)}>{schools.map(school => <option key={school.id} value={school.id}>{school.name} · {school.role.replaceAll("_"," ")}</option>)}</Select><button onClick={openSchoolWorkspace} disabled={!selectedSchoolId}>Open school workspace <ChevronRight size={15}/></button></>}<span className="founder-session"><i/> Secure Founder session</span><button onClick={() => void checkHealth()} disabled={checkingHealth}><RefreshCw size={15}/> Refresh health</button></div></header>
      <div className="founder-content">
        {section === "overview" && <>
          <section className="founder-command-heading">
            <div><span className="founder-eyebrow">FOUNDER OPERATIONS</span><h2>Platform command centre</h2><p>A live operational picture of schools, subscriptions, billing exposure and recent platform activity.</p></div>
            <button type="button" onClick={() => { void loadOverview(); void loadOperations(); void loadAudit("", 0, false); void checkHealth(); }}><RefreshCw size={15}/> Refresh all data</button>
          </section>
          {(overviewError || operationsError) && <p className="founder-data-error" role="alert">{[overviewError, operationsError].filter(Boolean).join(" · ")}</p>}
          <div className="founder-command-status">
            <div><span className={health ? "is-up" : checkingHealth ? "is-wait" : "is-down"}/><span><strong>API</strong><small>{health ? "Responding" : healthError || "Checking"}</small></span></div>
            <div><span className={operationsLoading ? "is-wait" : operationsError ? "is-down" : "is-up"}/><span><strong>Billing data</strong><small>{operationsLoading ? "Refreshing" : operationsError ? "Partially unavailable" : "Connected"}</small></span></div>
            <div><span className="is-neutral"/><span><strong>Database / Redis telemetry</strong><small>Not yet exposed to Founder dashboard</small></span></div>
            <div className="founder-command-updated"><small>Last API check</small><strong>{health?.timestamp ? new Date(health.timestamp).toLocaleTimeString() : "Not checked"}</strong></div>
          </div>
          <div className="founder-command-metrics">
            <article><span>Registered schools</span><strong>{overview ? overview.schoolsTotal : "—"}</strong><small>{overview ? overview.schoolsActive + " active" : "Loading platform totals"}</small></article>
            <article><span>Students on platform</span><strong>{overview ? overview.studentsTotal.toLocaleString() : "—"}</strong><small>Across all registered schools</small></article>
            <article><span>Current subscriptions</span><strong>{overview ? overview.subscriptionsActive : "—"}</strong><small>{overview ? `${Math.max(0, overview.subscriptionsActive - overview.subscriptionsTrialing)} active · ${overview.subscriptionsTrialing} trialing` : "Loading platform totals"}</small></article>
            <article><span>Outstanding platform invoices</span><strong>{operationsLoading || invoicesLoadError ? "—" : outstandingInvoices.length}</strong><small>{invoicesLoadError || outstandingSummary}</small></article>
            <article><span>Platform users</span><strong>{overview ? overview.usersTotal : "—"}</strong><small>{overview ? overview.usersActive + " active accounts" : "Loading platform totals"}</small></article>
            <article><span>Audit events · 30 days</span><strong>{overview ? overview.auditEventsLast30Days.toLocaleString() : "—"}</strong><small>Traceable platform activity</small></article>
          </div>
          <div className="founder-command-columns">
            <section className="founder-command-panel">
              <div className="founder-command-panel-head"><div><span className="founder-eyebrow">ACTION QUEUE</span><h3>Needs your attention</h3></div><span>{invoicesLoadError || schoolsLoadError ? "Partial · " : ""}{(() => { const overdue = overdueInvoices.length; const noPlan = platformSchools.filter(s => !s.subscription).length; const atRisk = platformSchools.filter(s => ["past_due","grace","suspended","expired"].includes(s.subscription?.status || "")).length; return overdue + noPlan + atRisk; })()} signals</span></div>
              {operationsLoading ? <p className="founder-empty">Loading billing and school signals…</p> : <>
                {invoicesLoadError && <p className="founder-data-error">{invoicesLoadError} Invoice alerts are unavailable.</p>}
                {schoolsLoadError && <p className="founder-data-error">{schoolsLoadError} Subscription alerts are unavailable.</p>}
                {overdueInvoices.slice(0,4).map(invoice => <div className="founder-action-row" key={invoice.id}><span className="founder-action-mark is-danger">!</span><div><strong>Overdue invoice · {invoice.invoiceNumber}</strong><small>{invoice.schoolName} · {formatInvoiceBalance(invoice)} outstanding</small></div><button onClick={() => setSection("schools")}>Review</button></div>)}
                {platformSchools.filter(s => !s.subscription).slice(0,4).map(school => <div className="founder-action-row" key={school.schoolId}><span className="founder-action-mark is-warning">•</span><div><strong>No platform subscription</strong><small>{school.schoolName} · {school.schoolStatus}</small></div><button onClick={() => setSection("schools")}>Review</button></div>)}
                {platformSchools.filter(s => ["past_due","grace","suspended","expired"].includes(s.subscription?.status || "")).slice(0,4).map(school => <div className="founder-action-row" key={school.schoolId}><span className="founder-action-mark is-warning">!</span><div><strong>Subscription · {school.subscription?.status.replaceAll("_"," ")}</strong><small>{school.schoolName} · {school.subscription?.planName || "Plan unavailable"}</small></div><button onClick={() => setSection("schools")}>Review</button></div>)}
                {!invoicesLoadError && !schoolsLoadError && overdueInvoices.length === 0 && !platformSchools.some(s => !s.subscription || ["past_due","grace","suspended","expired"].includes(s.subscription?.status || "")) && <div className="founder-command-clear"><ShieldCheck size={18}/><div><strong>No billing exceptions detected</strong><small>Based on the subscription and invoice records currently available.</small></div></div>}
              </>}
              <button className="founder-command-link" onClick={() => setSection("schools")}>Open school and billing administration <ChevronRight size={15}/></button>
            </section>
            <section className="founder-command-panel">
              <div className="founder-command-panel-head"><div><span className="founder-eyebrow">PLATFORM ACTIVITY</span><h3>Recent audit events</h3></div><button onClick={() => setSection("audit")}>View all</button></div>
              {directoryLoading && !auditEvents.length ? <p className="founder-empty">Loading recent audit activity…</p> : auditEvents.slice(0,6).map(event => <div className="founder-activity-row" key={event.id}><span className="founder-activity-dot"/><div><strong>{event.action.replaceAll("_"," ")}</strong><small>{event.schoolName || "Platform"} · {event.actorName || event.actorEmail || "Unknown actor"}</small><time>{new Date(event.createdAt).toLocaleString()}</time></div></div>)}
              {!directoryLoading && !auditEvents.length && <p className="founder-empty">No audit events returned for the current view.</p>}
              <button className="founder-command-link" onClick={() => setSection("users")}>Find a platform account <ChevronRight size={15}/></button>
            </section>
          </div>
          <section className="founder-command-panel founder-command-school-panel">
            <div className="founder-command-panel-head"><div><span className="founder-eyebrow">SCHOOL PORTFOLIO</span><h3>Subscription coverage</h3><p>See which schools have an active plan and which need follow-up.</p></div><button onClick={() => setSection("schools")}>Manage schools <ChevronRight size={15}/></button></div>
            <div className="founder-command-table-wrap"><table className="founder-command-table"><thead><tr><th>School</th><th>School status</th><th>Plan</th><th>Subscription</th><th>Period ends</th></tr></thead><tbody>
              {platformSchools.slice(0,8).map(school => <tr key={school.schoolId}><td><strong>{school.schoolName}</strong><small>{school.schoolNumber || school.schoolId.slice(0,8)}</small></td><td>{school.schoolStatus}</td><td>{school.subscription?.planName || "No plan"}</td><td><span className={["active","trialing"].includes(school.subscription?.status || "") ? "founder-sub-good" : "founder-sub-alert"}>{school.subscription?.status?.replaceAll("_"," ") || "Unassigned"}</span></td><td>{school.subscription?.periodEnd ? new Date(school.subscription.periodEnd).toLocaleDateString() : "—"}</td></tr>)}
              {!operationsLoading && schoolsLoadError && <tr><td colSpan={5}>{schoolsLoadError}</td></tr>}
              {!operationsLoading && !schoolsLoadError && platformSchools.length === 0 && <tr><td colSpan={5}>No school billing records returned.</td></tr>}
            </tbody></table></div>
          </section>
          <div className="founder-command-footer"><span>Founder identity remains separate from school staff workspaces.</span><span>Read-only operational overview · billing actions remain in their dedicated workflows.</span></div>
        </> }
        {section === "schools" && <>
          <section className="founder-page-intro"><span className="founder-eyebrow">CENTRAL SCHOOL ADMINISTRATION</span><h2>Schools & billing</h2><p>Review the school billing directory, subscription status, plans and platform invoices. This view leaves your existing school memberships and permissions unchanged.</p></section>
          <PlatformBilling accessToken={session.access_token} mode="platform"/>
        </>}
        {section === "users" && <>
          <section className="founder-page-intro"><span className="founder-eyebrow">PLATFORM-WIDE DIRECTORY</span><h2>Platform users</h2><p>Read-only account directory across all schools. School memberships and permissions are displayed for oversight; this page does not change accounts.</p></section>
          <form className="founder-search" onSubmit={event => { event.preventDefault(); void loadUsers(); }}>
            <input aria-label="Search platform users" value={userSearch} onChange={event => setUserSearch(event.target.value)} placeholder="Search by name, email or school"/>
            <button type="submit" disabled={directoryLoading}><RefreshCw size={14}/> Search</button>
          </form>
          {directoryError && <p className="founder-data-error">{directoryError}</p>}
          <div className="founder-directory-list">
            {directoryLoading ? <p className="founder-empty">Loading users…</p> : users.length === 0 ? <p className="founder-empty">No matching accounts found.</p> : users.map(user => <article key={user.userId}>
              <div className="founder-directory-avatar">{(user.fullName || user.email || "?").slice(0,1).toUpperCase()}</div>
              <div className="founder-directory-main"><strong>{user.fullName || "Name not provided"}</strong><span>{user.email}</span><small>Created {new Date(user.createdAt).toLocaleDateString()} · {user.status}</small>
                <div className="founder-membership-tags">{user.memberships.length ? user.memberships.map(m => <span key={m.schoolId}>{m.schoolName} · {m.role.replaceAll("_"," ")} · {m.status.replaceAll("_"," ")}</span>) : <span>No school memberships</span>}</div>
              </div>
            </article>)}
          </div>
          {userHasMore && <button className="founder-load-more" disabled={directoryLoading} onClick={() => void loadUsers(userSearch, userOffset, true)}>{directoryLoading ? "Loading…" : "Load more users"}</button>}
        </>}
        {section === "audit" && <>
          <section className="founder-page-intro"><span className="founder-eyebrow">PLATFORM GOVERNANCE</span><h2>Audit explorer</h2><p>Search attributable actions across schools. Audit records are read-only and are never hidden or rewritten by ghost mode.</p></section>
          <form className="founder-search" onSubmit={event => { event.preventDefault(); void loadAudit(); }}>
            <input aria-label="Search audit events" value={auditSearch} onChange={event => setAuditSearch(event.target.value)} placeholder="Search action, school, actor or entity"/>
            <button type="submit" disabled={directoryLoading}><RefreshCw size={14}/> Search</button>
          </form>
          {directoryError && <p className="founder-data-error">{directoryError}</p>}
          <div className="founder-audit-list">
            {directoryLoading ? <p className="founder-empty">Loading audit events…</p> : auditEvents.length === 0 ? <p className="founder-empty">No matching audit events found.</p> : auditEvents.map(event => <article key={event.id}>
              <div className="founder-audit-icon"><Activity size={16}/></div>
              <div className="founder-audit-main"><strong>{event.action}</strong><span>{event.schoolName || "Platform-level event"} · {event.actorName || event.actorEmail || "Unknown actor"}</span><small>{event.entityType}{event.entityId ? ` · ${event.entityId}` : ""} · {new Date(event.createdAt).toLocaleString()}</small></div>
            </article>)}
          </div>
          {auditHasMore && <button className="founder-load-more" disabled={directoryLoading} onClick={() => void loadAudit(auditSearch, auditOffset, true)}>{directoryLoading ? "Loading…" : "Load more events"}</button>}
        </>}
        {section === "support" && <FounderSupport accessToken={session.access_token} schools={[...platformSchools.map(school => ({ schoolId: school.schoolId, schoolName: school.schoolName, schoolStatus: school.schoolStatus, subscriptionStatus: school.subscription?.status })), ...schools.map(school => ({ schoolId: school.id, schoolName: school.name, schoolStatus: "membership" }))].filter((school, index, all) => all.findIndex(item => item.schoolId === school.schoolId) === index)}/>}
        {section === "security" && <>
          <section className="founder-page-intro"><span className="founder-eyebrow">IDENTITY & GOVERNANCE</span><h2>Security and access boundaries</h2><p>Your platform identity is separate from how your existing school owner/admin memberships are displayed.</p></section>
          <div className="founder-security-card"><div className="founder-security-icon"><ShieldCheck size={22}/></div><div><strong>Founder identity is hidden from ordinary school directories</strong><p>Your existing school owner/admin memberships remain active so you can enter those workspaces with your current permissions. The Founder account is filtered from People &amp; Access, the Staff directory and staff leave listings. Sensitive actions must remain attributable in audit records.</p><span className="founder-status-good">FOUNDER DIRECTORY FILTER INCLUDED IN THIS RELEASE</span></div></div>
          <div className="founder-security-card"><div className="founder-security-icon"><Users size={22}/></div><div><strong>Founder-only oversight tools</strong><p>The central user directory and audit explorer are read-only. Account changes remain in their authorised workflows, and every action remains attributable in the audit trail.</p><span className="founder-status-good">READ-ONLY OVERSIGHT CONNECTED</span></div></div>
        </>}
        {section === "health" && <>
          <section className="founder-page-intro"><span className="founder-eyebrow">OPERATIONS</span><h2>System health</h2><p>Basic live API availability check. This does not yet represent a full database, Redis, queue or deployment telemetry dashboard.</p></section>
          <div className="founder-health-card"><div className="founder-health-title"><span className="founder-health-icon"><Server size={20}/></span><div><strong>EduManager API</strong><small>Public health endpoint</small></div><span className={health ? "founder-health-ok" : "founder-health-bad"}>{health ? "Operational" : healthError ? "Unavailable" : "Checking"}</span></div>
            {healthError && <p className="founder-health-error">{healthError}</p>}
            {health && <dl><div><dt>Service</dt><dd>{health.service}</dd></div><div><dt>Last checked</dt><dd>{new Date(health.timestamp).toLocaleString()}</dd></div></dl>}
            <button onClick={() => void checkHealth()} disabled={checkingHealth}><RefreshCw size={15}/>{checkingHealth ? "Checking…" : "Run health check"}</button>
          </div>
        </>}
      </div>
    </main>
  </div>;
}
