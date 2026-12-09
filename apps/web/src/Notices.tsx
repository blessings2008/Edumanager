import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { Megaphone, Plus, Search, Pin, CalendarDays, Users, X, Archive, Send, Filter, BellRing, LoaderCircle, RefreshCw, Pencil, Save } from "lucide-react";
import { supabase } from "./supabase";
import "./notices.css";

type NoticeCategory = "academic" | "events" | "administration" | "urgent";
type NoticeAudience = "all_school" | "students" | "teaching_staff" | "parents_guardians" | "all_staff";
type NoticeStatus = "published" | "draft" | "archived";
type Notice = {
  notice_id: string;
  title: string;
  body: string;
  category: NoticeCategory;
  audience: NoticeAudience;
  notice_status: NoticeStatus;
  pinned: boolean;
  published_at: string | null;
  created_at: string;
  updated_at: string;
  author_name: string;
};
type NoticeDraft = { title: string; body: string; category: NoticeCategory; audience: NoticeAudience };
const categories: { value: NoticeCategory | "all"; label: string }[] = [
  { value: "all", label: "All categories" },
  { value: "academic", label: "Academic" },
  { value: "events", label: "Events" },
  { value: "administration", label: "Administration" },
  { value: "urgent", label: "Urgent" },
];
const audiences: { value: NoticeAudience; label: string }[] = [
  { value: "all_school", label: "Whole school" },
  { value: "students", label: "Students" },
  { value: "teaching_staff", label: "Teaching staff" },
  { value: "parents_guardians", label: "Parents and guardians" },
  { value: "all_staff", label: "All staff" },
];
const emptyDraft: NoticeDraft = { title: "", body: "", category: "academic", audience: "all_school" };
function displayDate(value: string | null) {
  if (!value) return "Not published";
  return new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
function audienceLabel(value: NoticeAudience) {
  return audiences.find((item) => item.value === value)?.label ?? "Whole school";
}
function categoryLabel(value: NoticeCategory) {
  return categories.find((item) => item.value === value)?.label ?? "Academic";
}
export function Notices({ schoolId, canRead = true, canWrite = false, onNotify }: {
  schoolId?: string; canRead?: boolean; canWrite?: boolean; onNotify: (message: string) => void;
}) {
  const [items, setItems] = useState<Notice[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<NoticeCategory | "all">("all");
  const [tab, setTab] = useState<"all" | NoticeStatus>("all");
  const [compose, setCompose] = useState(false);
  const [selected, setSelected] = useState<Notice | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftPinned, setDraftPinned] = useState(false);
  const [draft, setDraft] = useState<NoticeDraft>(emptyDraft);

  const loadNotices = useCallback(async () => {
    if (!schoolId || !supabase || !canRead) { setItems([]); setLoading(false); return; }
    setLoading(true);
    setError("");
    const { data, error: loadError } = await supabase.rpc("get_school_notices", {
      p_school_id: schoolId, p_status: "all", p_category: null, p_search: null, p_limit: 200,
    });
    if (loadError) {
      setError(loadError.message || "Notices could not be loaded. Please try again.");
      setItems([]);
    } else {
      setItems((data ?? []) as Notice[]);
    }
    setLoading(false);
  }, [schoolId, canRead]);

  useEffect(() => { void loadNotices(); }, [loadNotices]);

  const filtered = useMemo(() => items.filter((notice) =>
    (tab === "all" || notice.notice_status === tab)
    && (category === "all" || notice.category === category)
    && [notice.title, notice.body, notice.author_name, audienceLabel(notice.audience)].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  ).sort((a, b) => Number(b.pinned) - Number(a.pinned) || new Date(b.created_at).getTime() - new Date(a.created_at).getTime()),
  [items, tab, category, query]);

  const openComposer = (notice?: Notice) => {
    if (notice) {
      setEditingId(notice.notice_id);
      setDraftPinned(notice.pinned);
      setDraft({ title: notice.title, body: notice.body, category: notice.category, audience: notice.audience });
    } else {
      setEditingId(null);
      setDraftPinned(false);
      setDraft(emptyDraft);
    }
    setSelected(null);
    setCompose(true);
  };

  const saveNotice = async (status: NoticeStatus, pinned = draftPinned) => {
    if (!supabase || !canWrite) return;
    setSaving(true);
    setError("");
    const { error: saveError } = await supabase.rpc("save_school_notice", {
      p_school_id: schoolId,
      p_notice_id: editingId,
      p_title: draft.title.trim(),
      p_body: draft.body.trim(),
      p_category: draft.category,
      p_audience: draft.audience,
      p_status: status,
      p_pinned: status === "published" && pinned,
    });
    if (saveError) {
      setError(saveError.message || "The notice could not be saved.");
      setSaving(false);
      return;
    }
    setSaving(false);
    setCompose(false);
    setSelected(null);
    setEditingId(null);
    setDraftPinned(false);
    setDraft(emptyDraft);
    onNotify(status === "published" ? "Notice published in the school workspace. No external message was sent." : status === "archived" ? "Notice archived." : "Notice saved as a draft.");
    await loadNotices();
  };

  const submitDraft = (event: FormEvent<HTMLFormElement>, status: NoticeStatus) => {
    event.preventDefault();
    void saveNotice(status);
  };

  const updateNotice = async (notice: Notice, status: NoticeStatus, pinned: boolean) => {
    if (!supabase || !canWrite) return;
    setSaving(true);
    const { error: updateError } = await supabase.rpc("save_school_notice", {
      p_school_id: schoolId,
      p_notice_id: notice.notice_id,
      p_title: notice.title,
      p_body: notice.body,
      p_category: notice.category,
      p_audience: notice.audience,
      p_status: status,
      p_pinned: status === "published" && pinned,
    });
    setSaving(false);
    if (updateError) { setError(updateError.message || "The notice could not be updated."); return; }
    setSelected(null);
    onNotify(status === "archived" ? "Notice archived." : pinned ? "Notice pinned." : "Notice updated.");
    await loadNotices();
  };

  const counts = {
    all: items.length,
    published: items.filter((notice) => notice.notice_status === "published").length,
    draft: items.filter((notice) => notice.notice_status === "draft").length,
    archived: items.filter((notice) => notice.notice_status === "archived").length,
    pinned: items.filter((notice) => notice.pinned && notice.notice_status === "published").length,
  };

  if (!schoolId) return <section className="panel"><div className="empty-state">Connect this preview to a school account to manage saved notices.</div></section>;
  if (!canRead) return <section className="panel"><div className="empty-state">Your school membership does not include permission to read notices.</div></section>;

  return <>
    <div className="stats-grid compact-stats notice-stats">
      <article className="stat-card"><div className="stat-card-top"><span>Published notices</span><span className="stat-icon blue"><Megaphone size={18}/></span></div><div className="stat-value">{counts.published}</div><div className="stat-foot"><span>Saved for this school</span><span>All audiences</span></div></article>
      <article className="stat-card"><div className="stat-card-top"><span>Drafts</span><span className="stat-icon amber"><Archive size={18}/></span></div><div className="stat-value">{counts.draft}</div><div className="stat-foot"><span>Not published</span><span>Private to authorised staff</span></div></article>
      <article className="stat-card"><div className="stat-card-top"><span>Pinned notices</span><span className="stat-icon green"><Pin size={18}/></span></div><div className="stat-value">{counts.pinned}</div><div className="stat-foot"><span>Highlighted updates</span><span>Published notices</span></div></article>
    </div>
    <section className="panel notices-panel">
      <div className="notices-toolbar"><div className="notices-tabs">{(["all","published","draft","archived"] as const).map((value) => <button key={value} className={tab===value?"active":""} onClick={() => setTab(value)}>{value==="all"?"All":value[0].toUpperCase()+value.slice(1)}<small>{counts[value]}</small></button>)}</div>
        <div className="notices-filters">{canWrite&&<button className="button-primary" onClick={() => openComposer()}><Plus size={15}/> Create notice</button>}<div className="search-box"><Search size={16}/><input aria-label="Search notices" placeholder="Search notices..." value={query} onChange={(event) => setQuery(event.target.value)}/></div><select className="select-control" aria-label="Filter category" value={category} onChange={(event) => setCategory(event.target.value as NoticeCategory | "all")}>{categories.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select><button className="icon-button" onClick={() => void loadNotices()} aria-label="Refresh notices"><RefreshCw size={15}/></button></div>
      </div>
      {error && <div className="workspace-error"><strong>Notices need attention</strong><p>{error}</p></div>}
      {loading ? <div className="empty-state"><LoaderCircle className="spin" size={18}/> Loading school notices…</div> : <div className="notice-feed">
        {filtered.map((notice) => <article className={"notice-item "+(notice.pinned?"is-pinned":"")} key={notice.notice_id}>
          <div className={"notice-category "+notice.category}>{notice.category==="urgent"?<BellRing size={16}/>:<Megaphone size={16}/>}</div>
          <div className="notice-copy"><div className="notice-title-line"><h3>{notice.title}</h3>{notice.pinned&&<span className="pinned-label"><Pin size={11}/> Pinned</span>}<span className={"notice-status "+notice.notice_status}>{notice.notice_status}</span></div><p>{notice.body}</p><div className="notice-meta"><span><CalendarDays size={13}/>{displayDate(notice.published_at ?? notice.created_at)}</span><span><Users size={13}/>{audienceLabel(notice.audience)}</span><span>By {notice.author_name}</span></div></div>
          <button className="icon-button" aria-label={"Open "+notice.title} onClick={() => {setSelected(notice);setError("");}}><Filter size={16}/></button>
        </article>)}
        {filtered.length===0&&<div className="empty-state">No notices match your filters. Create a notice or try another search.</div>}
      </div>}
      <div className="timetable-footer"><span>{filtered.length} notices shown</span><span>School records · No external delivery configured</span></div>
    </section>
    <div className="notice-panel"><BellRing size={18}/><div><strong>Publishing and delivery</strong><p>Notices are saved to this school's records. Published all-school and parent/guardian notices appear in the Parent Portal. Student-only notices are not yet connected to a student portal. Read-only members see published notices, while drafts and archived notices are restricted to notice editors. SMS, email, WhatsApp delivery and read receipts are not connected.</p></div></div>

    {selected&&<div className="modal-backdrop" role="presentation" onMouseDown={(event)=>{if(event.target===event.currentTarget)setSelected(null);}}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="notice-detail-title"><div className="modal-heading"><div><span className="page-eyebrow">{categoryLabel(selected.category).toUpperCase()} · {selected.notice_status.toUpperCase()}</span><h2 id="notice-detail-title">{selected.title}</h2><p>{displayDate(selected.published_at ?? selected.created_at)} · {selected.author_name}</p></div><button className="icon-button" onClick={()=>setSelected(null)} aria-label="Close"><X size={18}/></button></div><p className="notice-detail-body">{selected.body}</p><div className="notice-detail-audience"><Users size={15}/> Audience: {audienceLabel(selected.audience)}</div><div className="modal-actions"><button className="secondary-button" onClick={()=>setSelected(null)}>Close</button>{canWrite&&<><button className="secondary-button" onClick={()=>openComposer(selected)}><Pencil size={14}/> Edit</button>{selected.notice_status==="published"&&<button className="secondary-button" disabled={saving} onClick={()=>void updateNotice(selected,"published",!selected.pinned)}><Pin size={14}/>{selected.pinned?"Unpin":"Pin"}</button>}{selected.notice_status!=="archived"&&<button className="button-primary" disabled={saving} onClick={()=>void updateNotice(selected,"archived",false)}><Archive size={14}/> Archive</button>}</>}</div></section></div>}
    {compose&&<div className="modal-backdrop" role="presentation" onMouseDown={(event)=>{if(event.target===event.currentTarget&&!saving)setCompose(false);}}><section className="modal notice-compose-modal" role="dialog" aria-modal="true" aria-labelledby="compose-title"><div className="modal-heading"><div><span className="page-eyebrow">SCHOOL COMMUNICATION</span><h2 id="compose-title">{editingId?"Edit notice":"Create a notice"}</h2><p>Write an announcement and choose who it is intended for.</p></div><button className="icon-button" onClick={()=>setCompose(false)} aria-label="Close" disabled={saving}><X size={18}/></button></div><form onSubmit={(event)=>submitDraft(event,"draft")}><label>Notice title<input required minLength={3} maxLength={120} value={draft.title} onChange={(event)=>setDraft({...draft,title:event.target.value})} placeholder="e.g. Sports day arrangements"/></label><label>Message<textarea required minLength={10} maxLength={5000} rows={5} value={draft.body} onChange={(event)=>setDraft({...draft,body:event.target.value})} placeholder="Write a clear message for your school community..."/></label><div className="notice-compose-grid"><label>Category<select value={draft.category} onChange={(event)=>setDraft({...draft,category:event.target.value as NoticeCategory})}>{categories.slice(1).map((item)=><option key={item.value} value={item.value}>{item.label}</option>)}</select></label><label>Intended audience<select value={draft.audience} onChange={(event)=>setDraft({...draft,audience:event.target.value as NoticeAudience})}>{audiences.map((item)=><option key={item.value} value={item.value}>{item.label}</option>)}</select></label></div>{error&&<p className="workspace-error">{error}</p>}<div className="modal-note"><BellRing size={15}/> Saving or publishing stores this notice only. No recipients are contacted.</div><div className="modal-actions"><button type="button" className="secondary-button" onClick={()=>setCompose(false)} disabled={saving}>Cancel</button><button type="submit" className="secondary-button" disabled={saving}><Save size={14}/> Save draft</button><button type="button" className="button-primary" disabled={saving} onClick={()=>{const form=document.querySelector<HTMLFormElement>(".notice-compose-modal form");if(form?.reportValidity())void saveNotice("published");}}><Send size={14}/> Publish</button></div></form></section></div>}
  </>;
}
export default Notices;
