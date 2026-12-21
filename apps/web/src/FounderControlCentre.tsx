import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import type { SchoolMembership } from "./SchoolWorkspace";
import { Activity, Building2, CreditCard, LayoutDashboard, LogOut, RefreshCw, ShieldCheck, Users, Server, ChevronRight } from "lucide-react";
import PlatformBilling from "./PlatformBilling";
import "./founder-control-centre.css";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");

type Section = "overview" | "schools" | "security" | "health";
type Health = { status: string; service: string; timestamp: string };

export default function FounderControlCentre({ session, schools, onSignOut, signingOut }: {
  session: Session; schools: SchoolMembership[]; onSignOut: () => void; signingOut: boolean;
}) {
  const [section, setSection] = useState<Section>("overview");
  const [selectedSchoolId, setSelectedSchoolId] = useState(schools[0]?.id ?? "");
  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState("");
  const [checkingHealth, setCheckingHealth] = useState(false);

  function openSchoolWorkspace() {
    if (!selectedSchoolId) return;
    window.location.assign(`${window.location.origin}/?workspace=school&schoolId=${encodeURIComponent(selectedSchoolId)}`);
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

  useEffect(() => { void checkHealth(); }, []);

  const nav = [
    { id: "overview" as const, label: "Overview", icon: LayoutDashboard },
    { id: "schools" as const, label: "Schools & billing", icon: Building2 },
    { id: "security" as const, label: "Security & access", icon: ShieldCheck },
    { id: "health" as const, label: "System health", icon: Activity },
  ];

  return <div className="founder-shell">
    <aside className="founder-sidebar">
      <div className="founder-brand"><span className="founder-mark">E</span><span>edu<strong>manager</strong><small>FOUNDER CONTROL CENTRE</small></span></div>
      <div className="founder-identity"><span className="founder-avatar">F</span><span><strong>Platform Founder</strong><small>Global authority · TT-000</small></span><span className="founder-live-dot" /></div>
      <nav className="founder-nav" aria-label="Founder control centre">
        <span className="founder-nav-label">PLATFORM</span>
        {nav.map(({ id, label, icon: Icon }) => <button key={id} type="button" className={section === id ? "active" : ""} onClick={() => setSection(id)}><Icon size={17}/><span>{label}</span><ChevronRight size={14}/></button>)}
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
        {section === "security" && <>
          <section className="founder-page-intro"><span className="founder-eyebrow">IDENTITY & GOVERNANCE</span><h2>Security and access boundaries</h2><p>Your platform identity is separate from how your existing school owner/admin memberships are displayed.</p></section>
          <div className="founder-security-card"><div className="founder-security-icon"><ShieldCheck size={22}/></div><div><strong>Founder identity is hidden from ordinary school directories</strong><p>Your existing school owner/admin memberships remain active so you can enter those workspaces with your current permissions. The Founder account is filtered from People &amp; Access, the Staff directory and staff leave listings. Sensitive actions must remain attributable in audit records.</p><span className="founder-status-good">FOUNDER DIRECTORY FILTER INCLUDED IN THIS RELEASE</span></div></div>
          <div className="founder-security-card"><div className="founder-security-icon"><Users size={22}/></div><div><strong>Central user directory and audit explorer</strong><p>School administrators continue to manage ordinary staff access. A cross-platform user directory and searchable platform-wide audit explorer still need dedicated Founder-authorised endpoints. Founder actions must never be erased or disguised in audit history.</p><span className="founder-status-pending">CENTRAL USER DIRECTORY & AUDIT EXPLORER NOT YET CONNECTED</span></div></div>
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
