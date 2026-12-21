import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import type { SchoolMembership } from "./SchoolWorkspace";
import { Activity, Building2, CreditCard, LayoutDashboard, LogOut, RefreshCw, ShieldCheck, Users, Server, ChevronRight } from "lucide-react";
import PlatformBilling from "./PlatformBilling";
import "./founder-control-centre.css";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");

type Section = "overview" | "schools" | "users" | "audit" | "security" | "health";
type Health = { status: string; service: string; timestamp: string };
type Overview = { schoolsTotal: number; schoolsActive: number; usersTotal: number; usersActive: number; membershipsActive: number; studentsTotal: number; subscriptionsActive: number; subscriptionsTrialing: number; auditEventsLast30Days: number };
type PlatformUser = { userId: string; fullName: string | null; email: string; status: string; createdAt: string; memberships: Array<{ schoolId: string; schoolName: string; role: string; status: string }> };
type PlatformAuditEvent = { id: string; schoolId: string | null; schoolName: string | null; actorUserId: string | null; actorName: string | null; actorEmail: string | null; action: string; entityType: string; entityId: string | null; createdAt: string };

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

  useEffect(() => { void checkHealth(); void loadOverview(); }, []);

  const nav = [
    { id: "overview" as const, label: "Overview", icon: LayoutDashboard },
    { id: "schools" as const, label: "Schools & billing", icon: Building2 },
    { id: "users" as const, label: "Platform users", icon: Users },
    { id: "audit" as const, label: "Audit explorer", icon: Activity },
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
      <header className="founder-topbar"><div><span>EDUMANAGER / PLATFORM</span><h1>{nav.find(item => item.id === section)?.label}</h1></div><div className="founder-top-actions">{schools.length > 0 && <><select aria-label="Choose a school workspace" value={selectedSchoolId} onChange={event => setSelectedSchoolId(event.target.value)}>{schools.map(school => <option key={school.id} value={school.id}>{school.name} · {school.role.replaceAll("_"," ")}</option>)}</select><button onClick={openSchoolWorkspace} disabled={!selectedSchoolId}>Open school workspace <ChevronRight size={15}/></button></>}<span className="founder-session"><i/> Secure Founder session</span><button onClick={() => void checkHealth()} disabled={checkingHealth}><RefreshCw size={15}/> Refresh health</button></div></header>
      <div className="founder-content">
        {section === "overview" && <>
          <section className="founder-welcome"><div><span className="founder-eyebrow">PLATFORM-WIDE OVERSIGHT</span><h2>Welcome to your Control Centre.</h2><p>Manage EduManager platform-wide while keeping your Founder identity out of ordinary school staff listings.</p></div><div className="founder-welcome-icon"><ShieldCheck size={30}/></div></section>
          <div className="founder-metric-grid">
            {overviewError && <p className="founder-data-error">{overviewError}</p>}
            {overview ? <>
              <article><span>Schools</span><strong>{overview.schoolsTotal}</strong><small>{overview.schoolsActive} active</small></article>
              <article><span>Platform users</span><strong>{overview.usersTotal}</strong><small>{overview.usersActive} active</small></article>
              <article><span>Students</span><strong>{overview.studentsTotal.toLocaleString()}</strong><small>Across all schools</small></article>
              <article><span>Subscriptions</span><strong>{overview.subscriptionsActive}</strong><small>{overview.subscriptionsTrialing} on trial</small></article>
              <article><span>Active memberships</span><strong>{overview.membershipsActive}</strong><small>School access records</small></article>
              <article><span>Audit events</span><strong>{overview.auditEventsLast30Days}</strong><small>Last 30 days</small></article>
            </> : !overviewError && <div className="founder-metric-loading">Loading platform totals…</div>}
          </div>
          <div className="founder-principle-grid">
            <article><Building2/><strong>Schools stay independent</strong><p>Each school retains its own administrators, staff, permissions and records.</p></article>
            <article><Users/><strong>Founder stays outside rosters</strong><p>Your account is not added to school staff or ordinary membership lists.</p></article>
            <article><CreditCard/><strong>Central billing control</strong><p>Review school subscriptions, plans, invoices and trial status centrally.</p></article>
          </div>
          <section className="founder-section-heading"><div><span className="founder-eyebrow">LIVE PLATFORM DATA</span><h2>Schools & subscriptions</h2><p>Subscription records and school coverage from the platform billing service.</p></div><button onClick={() => setSection("schools")}>Open school administration <ChevronRight size={15}/></button></section>
          <PlatformBilling accessToken={session.access_token} mode="platform"/>
        </>}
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
