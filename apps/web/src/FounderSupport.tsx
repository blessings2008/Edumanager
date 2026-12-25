import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { AlertCircle, ArrowUpRight, ClipboardList, MessageSquare, Plus, RefreshCw, Search, ShieldCheck, X } from "lucide-react";
import "./founder-support.css";
import { Select } from "./SearchableSelect";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");
type School = { schoolId: string; schoolName: string; schoolStatus: string; subscriptionStatus?: string };
type Note = { id: string; body: string; authorName: string | null; createdAt: string };
type AuditEvent = { id: string; action: string; entityType: string; entityId: string | null; actorName: string | null; actorEmail: string | null; createdAt: string };
type Ticket = {
  id: string; ticketNumber: string; schoolId: string; schoolName: string; reporterName: string;
  reporterEmail: string | null; category: string; priority: string; status: string; title: string;
  description: string; assignee: string | null; resolution: string | null; createdAt: string;
  updatedAt: string; resolvedAt: string | null; notes: Note[];
};
const categories = [
  ["academic","Academic / results"],["student_records","Student records / transfers"],["finance","Fees and finance"],
  ["access","Accounts and permissions"],["technical","Technical / performance"],["administration","School administration"],
  ["feature_request","Feature request"],["other","Other"],
];
const priorities = ["critical","high","normal","low"];
const statuses = ["new","investigating","waiting_on_school","escalated","resolved","closed"];
const label = (value: string) => value.replaceAll("_"," ").replace(/\b\w/g, c => c.toUpperCase());

export default function FounderSupport({ accessToken, schools }: { accessToken: string; schools: School[] }) {
  const [tickets,setTickets] = useState<Ticket[]>([]);
  const [selectedId,setSelectedId] = useState("");
  const [search,setSearch] = useState("");
  const [statusFilter,setStatusFilter] = useState("");
  const [priorityFilter,setPriorityFilter] = useState("");
  const [loading,setLoading] = useState(true);
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [showCreate,setShowCreate] = useState(false);
  const [showUpdate,setShowUpdate] = useState(false);
  const [schoolId,setSchoolId] = useState(schools[0]?.schoolId || "");
  const [reporterName,setReporterName] = useState("");
  const [reporterEmail,setReporterEmail] = useState("");
  const [category,setCategory] = useState("technical");
  const [priority,setPriority] = useState("normal");
  const [title,setTitle] = useState("");
  const [description,setDescription] = useState("");
  const [note,setNote] = useState("");
  const [relatedAudit,setRelatedAudit] = useState<AuditEvent[]>([]);
  const [auditLoading,setAuditLoading] = useState(false);
  const [nextStatus,setNextStatus] = useState("");
  const [nextPriority,setNextPriority] = useState("");
  const [assignee,setAssignee] = useState("");
  const [resolution,setResolution] = useState("");
  const [reason,setReason] = useState("");

  async function request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const response = await fetch(`${API_URL}${path}`, {
      method, headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json", ...(body ? { "Content-Type":"application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), cache: "no-store",
    });
    const payload = await response.json().catch(() => ({})) as { data?: T; message?: string };
    if (!response.ok) throw new Error(payload.message || "The support request could not be completed.");
    return payload.data as T;
  }
  async function load() {
    setLoading(true); setError("");
    try {
      const params = new URLSearchParams({ limit:"100", offset:"0" });
      if (search.trim()) params.set("search",search.trim());
      if (statusFilter) params.set("status",statusFilter);
      if (priorityFilter) params.set("priority",priorityFilter);
      const rows = await request<Ticket[]>(`/api/v1/platform/support-tickets?${params}`);
      setTickets(Array.isArray(rows) ? rows : []);
      setSelectedId(current => rows.some(t => t.id === current) ? current : rows[0]?.id || "");
    } catch(e) { setError(e instanceof Error ? e.message : "Unable to load support tickets."); }
    finally { setLoading(false); }
  }
  useEffect(() => { if (!schoolId && schools.length) setSchoolId(schools[0].schoolId); }, [schools,schoolId]);
  useEffect(() => { void load(); }, [statusFilter,priorityFilter]);
  const selected = useMemo(() => tickets.find(t => t.id === selectedId) || null,[tickets,selectedId]);
  useEffect(() => {
    if (!selected) { setRelatedAudit([]); return; }
    let active = true;
    setAuditLoading(true);
    const params = new URLSearchParams({ schoolId: selected.schoolId, limit: "8", offset: "0" });
    request<AuditEvent[]>(`/api/v1/platform/audit-events?${params}`).then(rows => {
      if (active) setRelatedAudit(Array.isArray(rows) ? rows : []);
    }).catch(() => { if (active) setRelatedAudit([]); }).finally(() => { if (active) setAuditLoading(false); });
    return () => { active = false; };
  }, [selectedId, accessToken]);
  async function createTicket(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    try {
      await request("/api/v1/platform/support-tickets","POST",{schoolId,reporterName,reporterEmail,category,priority,title,description});
      setShowCreate(false); setReporterName(""); setReporterEmail(""); setTitle(""); setDescription("");
      setNotice("Ticket created and recorded in the audit trail."); await load();
    } catch(e) { setError(e instanceof Error ? e.message : "Unable to create ticket."); }
    finally { setSaving(false); }
  }
  async function addNote(event: FormEvent) {
    event.preventDefault(); if (!selected) return; setSaving(true); setError(""); setNotice("");
    try { await request(`/api/v1/platform/support-tickets/${selected.id}/notes`,"POST",{body:note}); setNote(""); setNotice("Internal note saved."); await load(); }
    catch(e) { setError(e instanceof Error ? e.message : "Unable to save note."); }
    finally { setSaving(false); }
  }
  async function updateTicket(event: FormEvent) {
    event.preventDefault(); if (!selected) return; setSaving(true); setError(""); setNotice("");
    try {
      await request(`/api/v1/platform/support-tickets/${selected.id}`,"PATCH",{status:nextStatus,priority:nextPriority,assignee, resolution, reason});
      setShowUpdate(false); setNotice("Ticket updated. The action and reason were audited."); await load();
    } catch(e) { setError(e instanceof Error ? e.message : "Unable to update ticket."); }
    finally { setSaving(false); }
  }
  function beginUpdate() {
    if (!selected) return;
    setNextStatus(selected.status); setNextPriority(selected.priority); setAssignee(selected.assignee || "");
    setResolution(selected.resolution || ""); setReason(""); setShowUpdate(true);
  }
  const openCount = tickets.filter(t => !["resolved","closed"].includes(t.status)).length;
  const criticalCount = tickets.filter(t => t.priority === "critical" && !["resolved","closed"].includes(t.status)).length;
  const resolvedCount = tickets.filter(t => ["resolved","closed"].includes(t.status)).length;

  return <div className="support-workspace">
    <div className="support-heading"><div><span className="founder-eyebrow">FOUNDER OPERATIONS / SERVICE DESK</span><h2>Support &amp; Issues</h2><p>Receive, investigate, track and resolve school issues with an attributable history.</p></div><button className="support-primary" onClick={() => setShowCreate(true)}><Plus size={16}/> New ticket</button></div>
    <div className="support-stats">
      <article><span>Open tickets</span><strong>{loading ? "—" : openCount}</strong><small>Awaiting resolution</small></article>
      <article><span>Critical open</span><strong>{loading ? "—" : criticalCount}</strong><small>Requires immediate attention</small></article>
      <article><span>Resolved in this view</span><strong>{loading ? "—" : resolvedCount}</strong><small>Based on loaded tickets</small></article>
      <article><span>Schools available</span><strong>{schools.length}</strong><small>School directory records loaded</small></article>
    </div>
    <div className="support-toolbar">
      <label className="support-search"><Search size={16}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search ticket, school or reporter"/></label>
      <Select aria-label="Filter by status" value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option value="">All statuses</option>{statuses.map(s=><option key={s} value={s}>{label(s)}</option>)}</Select>
      <Select aria-label="Filter by priority" value={priorityFilter} onChange={e=>setPriorityFilter(e.target.value)}><option value="">All priorities</option>{priorities.map(p=><option key={p} value={p}>{label(p)}</option>)}</Select>
      <button onClick={()=>void load()} disabled={loading}><RefreshCw size={15}/> Refresh</button>
      <button onClick={()=>void load()} disabled={loading}>Search</button>
    </div>
    {error && <p className="support-error" role="alert"><AlertCircle size={15}/>{error}</p>}
    {notice && <p className="support-notice" role="status"><ShieldCheck size={15}/>{notice}</p>}
    <div className="support-layout">
      <section className="support-ticket-list">
        <div className="support-list-head"><strong>Ticket queue</strong><span>{tickets.length} loaded</span></div>
        {loading ? <div className="support-empty">Loading tickets…</div> : tickets.length === 0 ? <div className="support-empty"><ClipboardList size={24}/><strong>No tickets found</strong><span>Create a ticket when a school reports an issue.</span></div> : tickets.map(t=><button key={t.id} className={selectedId===t.id?"support-ticket active":"support-ticket"} onClick={()=>setSelectedId(t.id)}>
          <span className="support-ticket-top"><strong>{t.ticketNumber}</strong><i className={`support-priority ${t.priority}`}>{label(t.priority)}</i></span>
          <b>{t.title}</b><span>{t.schoolName}</span><small>{label(t.status)} · {new Date(t.updatedAt).toLocaleDateString()}</small>
        </button>)}
      </section>
      <section className="support-detail">
        {!selected ? <div className="support-empty"><MessageSquare size={25}/><strong>Select a ticket</strong><span>Choose an issue from the queue to inspect its history.</span></div> : <>
          <div className="support-detail-head"><div><span className="support-ticket-id">{selected.ticketNumber} · {label(selected.category)}</span><h3>{selected.title}</h3><p>{selected.schoolName} · Reported by {selected.reporterName}{selected.reporterEmail ? ` · ${selected.reporterEmail}` : ""}</p></div><button onClick={beginUpdate}>Manage ticket <ArrowUpRight size={15}/></button></div>
          <div className="support-badges"><i className={`support-priority ${selected.priority}`}>{label(selected.priority)}</i><i className={`support-status ${selected.status}`}>{label(selected.status)}</i><span>{selected.assignee ? `Assigned: ${selected.assignee}` : "Unassigned"}</span></div>
          <div className="support-school-context"><strong>School context</strong><span>{schools.find(s => s.schoolId === selected.schoolId)?.schoolStatus || "Status unavailable"} · {schools.find(s => s.schoolId === selected.schoolId)?.subscriptionStatus || "Subscription details unavailable"}</span></div>
          <div className="support-description"><strong>Issue description</strong><p>{selected.description}</p></div>
          <div className="support-meta"><span>Created {new Date(selected.createdAt).toLocaleString()}</span><span>Last updated {new Date(selected.updatedAt).toLocaleString()}</span></div>
          {selected.resolution && <div className="support-resolution"><strong>Resolution recorded</strong><p>{selected.resolution}</p></div>}
          <div className="support-history"><h4>Recent school audit activity <span>{relatedAudit.length}</span></h4>
            {auditLoading ? <p className="support-muted">Loading related school activity…</p> : relatedAudit.length === 0 ? <p className="support-muted">No recent school audit events available.</p> : relatedAudit.map(event=><article key={event.id}><p>{label(event.action)} · {event.entityType}{event.entityId ? ` · ${event.entityId}` : ""}</p><small>{event.actorName || event.actorEmail || "Unknown actor"} · {new Date(event.createdAt).toLocaleString()}</small></article>)}
          </div>
          <div className="support-history"><h4>Internal investigation notes <span>{selected.notes.length}</span></h4>
            {selected.notes.length===0 ? <p className="support-muted">No internal notes yet.</p> : selected.notes.map(n=><article key={n.id}><p>{n.body}</p><small>{n.authorName || "Founder"} · {new Date(n.createdAt).toLocaleString()}</small></article>)}
          </div>
          <form className="support-note-form" onSubmit={addNote}><label>Add an internal note<textarea value={note} onChange={e=>setNote(e.target.value)} required maxLength={4000} placeholder="Record what you checked, what you found, or the next step…"/></label><button className="support-primary" disabled={saving || !note.trim()}><MessageSquare size={15}/>{saving?"Saving…":"Save internal note"}</button></form>
        </>}
      </section>
    </div>
    {showCreate && <div className="support-modal-backdrop" role="presentation"><form className="support-modal" onSubmit={createTicket}><div className="support-modal-head"><div><span className="founder-eyebrow">NEW SUPPORT RECORD</span><h3>Create a ticket</h3></div><button type="button" onClick={()=>setShowCreate(false)} aria-label="Close"><X size={18}/></button></div>
      <label>Affected school<Select required value={schoolId} onChange={e=>setSchoolId(e.target.value)}><option value="">Select school</option>{schools.map(s=><option key={s.schoolId} value={s.schoolId}>{s.schoolName}</option>)}</Select></label>
      <div className="support-form-grid"><label>Reporter name<input required minLength={2} maxLength={120} value={reporterName} onChange={e=>setReporterName(e.target.value)} placeholder="Name of person reporting"/></label><label>Reporter email (optional)<input type="email" maxLength={254} value={reporterEmail} onChange={e=>setReporterEmail(e.target.value)} placeholder="name@school.mw"/></label></div>
      <div className="support-form-grid"><label>Category<Select value={category} onChange={e=>setCategory(e.target.value)}>{categories.map(([v,l])=><option key={v} value={v}>{l}</option>)}</Select></label><label>Priority<Select value={priority} onChange={e=>setPriority(e.target.value)}>{priorities.map(p=><option key={p} value={p}>{label(p)}</option>)}</Select></label></div>
      <label>Issue title<input required minLength={5} maxLength={180} value={title} onChange={e=>setTitle(e.target.value)} placeholder="Briefly describe the problem"/></label>
      <label>What happened?<textarea required minLength={10} maxLength={5000} value={description} onChange={e=>setDescription(e.target.value)} placeholder="Include the affected module, what the user expected, what happened instead, and any error shown."/></label>
      <div className="support-modal-actions"><button type="button" onClick={()=>setShowCreate(false)}>Cancel</button><button className="support-primary" disabled={saving || !schoolId}>{saving?"Creating…":"Create ticket"}</button></div>
    </form></div>}
    {showUpdate && selected && <div className="support-modal-backdrop" role="presentation"><form className="support-modal" onSubmit={updateTicket}><div className="support-modal-head"><div><span className="founder-eyebrow">{selected.ticketNumber}</span><h3>Manage ticket</h3></div><button type="button" onClick={()=>setShowUpdate(false)} aria-label="Close"><X size={18}/></button></div>
      <div className="support-form-grid"><label>Status<Select value={nextStatus} onChange={e=>setNextStatus(e.target.value)}>{statuses.map(s=><option key={s} value={s}>{label(s)}</option>)}</Select></label><label>Priority<Select value={nextPriority} onChange={e=>setNextPriority(e.target.value)}>{priorities.map(p=><option key={p} value={p}>{label(p)}</option>)}</Select></label></div>
      <label>Assignee label (optional)<input maxLength={120} value={assignee} onChange={e=>setAssignee(e.target.value)} placeholder="e.g. Founder / API engineering"/></label>
      <label>Resolution (required when resolving)<textarea value={resolution} onChange={e=>setResolution(e.target.value)} maxLength={4000} placeholder="Record the verified fix or outcome."/></label>
      <label>Reason for this change (required)<textarea value={reason} onChange={e=>setReason(e.target.value)} minLength={3} maxLength={500} required placeholder="Why is this status, priority or assignment changing?"/></label>
      <div className="support-modal-actions"><button type="button" onClick={()=>setShowUpdate(false)}>Cancel</button><button className="support-primary" disabled={saving}>{saving?"Saving…":"Save changes"}</button></div>
    </form></div>}
  </div>;
}
