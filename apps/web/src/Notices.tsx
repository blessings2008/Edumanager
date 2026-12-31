import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WorkspaceContentSkeleton } from "./Skeleton";
import type { FormEvent } from "react";
import {
  Megaphone, Plus, Search, Pin, CalendarDays, Users, X, Archive, Send,
  BellRing, LoaderCircle, RefreshCw, Pencil, Save, Eye, FileText,
} from "lucide-react";
import { supabase } from "./supabase";
import "./notices.css";
import { Select } from "./SearchableSelect";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");

type NoticeCategory = "academic" | "events" | "administration" | "urgent";
type NoticeAudience = "all_school" | "students" | "teaching_staff" | "parents_guardians" | "all_staff";
type NoticeStatus = "published" | "draft" | "archived";
type NoticeFeeTarget = "all_parents" | "outstanding_balance" | "paid_up";
type Notice = {
  notice_id: string;
  title: string;
  body: string;
  category: NoticeCategory;
  audience: NoticeAudience;
  fee_target: NoticeFeeTarget;
  notice_status: NoticeStatus;
  pinned: boolean;
  published_at: string | null;
  created_at: string;
  updated_at: string;
  author_name: string;
};
type NoticeDraft = { title: string; body: string; category: NoticeCategory; audience: NoticeAudience; feeTarget: NoticeFeeTarget };
type SmsLedgerEntry = { id: string; entryType: string; creditsDelta: number; balanceAfter: number; amountMwk: number | null; description: string; createdAt: string };
type SmsWallet = { balanceCredits: number; reservedCredits: number; availableCredits: number; pricePerSmsSegmentMwk: number; minimumTopupCredits: number; recentTransactions: SmsLedgerEntry[] };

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
const emptyDraft: NoticeDraft = { title: "", body: "", category: "academic", audience: "all_school", feeTarget: "all_parents" };

function displayDate(value: string | null) {
  if (!value) return "Not published";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Date unavailable"
    : date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
function audienceLabel(value: NoticeAudience) {
  return audiences.find((item) => item.value === value)?.label ?? "Whole school";
}
function feeTargetLabel(value: NoticeFeeTarget) {
  if (value === "outstanding_balance") return "Parents with outstanding fees";
  if (value === "paid_up") return "Parents with fully paid fees";
  return "All parents";
}
function categoryLabel(value: NoticeCategory) {
  return categories.find((item) => item.value === value)?.label ?? "Academic";
}
function excerpt(value: string, limit = 190) {
  const clean = value.trim();
  return clean.length > limit ? clean.slice(0, limit).trimEnd() + "…" : clean;
}

export function Notices({ schoolId, canRead = true, canWrite = false, onNotify }: {
  schoolId?: string; canRead?: boolean; canWrite?: boolean; onNotify: (message: string) => void;
}) {
  const [items, setItems] = useState<Notice[]>([]);
  const [smsWallet, setSmsWallet] = useState<SmsWallet | null>(null);
  const [smsWalletError, setSmsWalletError] = useState("");
  const [buyingSms, setBuyingSms] = useState(false);
  const [smsTopupCredits, setSmsTopupCredits] = useState("100");
  const [deliverySummary, setDeliverySummary] = useState<{ eligible_recipients: number; awaiting_provider: number; queued: number; sent: number; delivered: number; failed: number; cancelled: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<NoticeCategory | "all">("all");
  const [tab, setTab] = useState<"all" | NoticeStatus>("all");
  const [audience, setAudience] = useState<NoticeAudience | "all">("all");
  const hasFilters = Boolean(query.trim() || category !== "all" || tab !== "all" || audience !== "all");
  const clearFilters = () => { setQuery(""); setCategory("all"); setTab("all"); setAudience("all"); };
  const [compose, setCompose] = useState(false);
  const [selected, setSelected] = useState<Notice | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftPinned, setDraftPinned] = useState(false);
  const [draft, setDraft] = useState<NoticeDraft>(emptyDraft);
  const formRef = useRef<HTMLFormElement>(null);

  const loadNotices = useCallback(async () => {
    if (!schoolId || !supabase || !canRead) {
      setItems([]);
      setLoading(false);
      return;
    }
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
    const { data: deliveryData } = await supabase.rpc("get_school_notice_delivery_summary", {
      p_school_id: schoolId, p_notice_id: null,
    });
    const delivery = Array.isArray(deliveryData) ? deliveryData[0] : null;
    setDeliverySummary(delivery && typeof delivery === "object" ? {
      eligible_recipients: Number(delivery.eligible_recipients ?? 0),
      awaiting_provider: Number(delivery.awaiting_provider ?? 0),
      queued: Number(delivery.queued ?? 0),
      sent: Number(delivery.sent ?? 0),
      delivered: Number(delivery.delivered ?? 0),
      failed: Number(delivery.failed ?? 0),
      cancelled: Number(delivery.cancelled ?? 0),
    } : null);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (token) {
        const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/sms-credits`, {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, cache: "no-store",
        });
        const payload: unknown = await response.json().catch(() => null);
        if (response.ok && payload && typeof payload === "object" && "data" in payload) {
          const data = (payload as { data: Record<string, unknown> }).data;
          setSmsWallet({ balanceCredits: Number(data.balanceCredits ?? 0), reservedCredits: Number(data.reservedCredits ?? 0),
            availableCredits: Number(data.availableCredits ?? 0),
            pricePerSmsSegmentMwk: Number(data.pricePerSmsSegmentMwk ?? 24),
            minimumTopupCredits: Number(data.minimumTopupCredits ?? 100),
            recentTransactions: Array.isArray(data.recentTransactions) ? data.recentTransactions as SmsLedgerEntry[] : [] });
          setSmsWalletError("");
        } else { setSmsWallet(null); setSmsWalletError("SMS credit balance is temporarily unavailable."); }
      }
    } catch { setSmsWallet(null); setSmsWalletError("SMS credit balance is temporarily unavailable."); }
    setLoading(false);
  }, [schoolId, canRead]);

  useEffect(() => { void loadNotices(); }, [loadNotices]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const txRef = params.get("tx_ref");
    if (params.get("sms_payment") !== "return" || !txRef?.startsWith("sms_") || !supabase) return;
    void (async () => {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token;
        if (!token) return;
        const response = await fetch(`${API_URL}/api/v1/payments/paychangu/status/${encodeURIComponent(txRef)}`, {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, cache: "no-store",
        });
        if (response.ok) {
          onNotify("SMS credit payment verified. Your wallet has been updated.");
          await loadNotices();
        } else {
          onNotify("Payment is not confirmed yet. Refresh your SMS balance in a moment.");
        }
      } catch {
        onNotify("Payment confirmation is still pending. Refresh your SMS balance shortly.");
      }
    })();
  }, [schoolId, loadNotices, onNotify]);



  const filtered = useMemo(() => items.filter((notice) =>
    (tab === "all" || notice.notice_status === tab)
    && (category === "all" || notice.category === category)
    && (audience === "all" || notice.audience === audience)
    && [notice.title, notice.body, notice.author_name, audienceLabel(notice.audience)]
      .join(" ").toLowerCase().includes(query.trim().toLowerCase())
  ).sort((a, b) =>
    Number(b.pinned) - Number(a.pinned)
    || new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  ), [items, tab, category, audience, query]);

  const counts = useMemo(() => ({
    all: items.length,
    published: items.filter((notice) => notice.notice_status === "published").length,
    draft: items.filter((notice) => notice.notice_status === "draft").length,
    archived: items.filter((notice) => notice.notice_status === "archived").length,
    pinned: items.filter((notice) => notice.pinned && notice.notice_status === "published").length,
  }), [items]);

  const dispatchNoticeSms = async (noticeId: string) => {
    if (!supabase || !schoolId || dispatching) return;
    setDispatching(true);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (sessionError || !token) throw new Error("Your session has expired. Sign in again before sending notices.");
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/notices/${encodeURIComponent(noticeId)}/dispatch-sms`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        cache: "no-store",
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok || !payload || typeof payload !== "object" || !("data" in payload)) {
        const message = payload && typeof payload === "object" && "message" in payload && typeof payload.message === "string"
          ? payload.message : "SMS delivery could not be completed.";
        throw new Error(message);
      }
      const data = (payload as { data: { queued?: number; failed?: number; batches?: number } }).data;
      const queued = Number(data.queued ?? 0);
      const failed = Number(data.failed ?? 0);
      onNotify(queued === 0 && failed === 0
        ? "No new parent SMS recipients were queued. They may already have been sent, or no guardians are opted in."
        : `${queued} parent SMS queued across ${Number(data.batches ?? 0)} TumaSend batch(es). ${failed} failed.`);
      await loadNotices();
    } catch (error) {
      onNotify(error instanceof Error ? `Notice published, but SMS delivery needs attention: ${error.message}` : "Notice published, but SMS delivery needs attention.");
    } finally {
      setDispatching(false);
    }
  };

  const buySmsCredits = async () => {
    const credits = Number(smsTopupCredits);
    if (!supabase || !schoolId || buyingSms || !Number.isSafeInteger(credits)
      || credits < (smsWallet?.minimumTopupCredits ?? 100) || credits > 1000000) return;
    setBuyingSms(true);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (sessionError || !token) throw new Error("Your session has expired. Sign in again.");
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/sms-credits/checkout`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ credits, requestId: crypto.randomUUID() }), cache: "no-store",
      });
      const payload: unknown = await response.json().catch(() => null);
      const data = payload && typeof payload === "object" && "data" in payload ? (payload as { data: { checkoutUrl?: unknown } }).data : null;
      if (!response.ok || !data) {
        const message = payload && typeof payload === "object" && "message" in payload && typeof payload.message === "string" ? payload.message : "SMS credit checkout could not be started.";
        throw new Error(message);
      }
      if (typeof data.checkoutUrl === "string") { window.location.assign(data.checkoutUrl); return; }
      await loadNotices();
      onNotify("SMS credits are already confirmed.");
    } catch (reason) { onNotify(reason instanceof Error ? reason.message : "SMS credit checkout could not be started."); }
    finally { setBuyingSms(false); }
  };

  const openComposer = (notice?: Notice) => {
    if (notice) {
      setEditingId(notice.notice_id);
      setDraftPinned(notice.pinned);
      setDraft({ title: notice.title, body: notice.body, category: notice.category, audience: notice.audience, feeTarget: notice.fee_target ?? "all_parents" });
    } else {
      setEditingId(null);
      setDraftPinned(false);
      setDraft(emptyDraft);
    }
    setError("");
    setSelected(null);
    setCompose(true);
  };

  const closeComposer = () => {
    if (saving) return;
    setCompose(false);
    setEditingId(null);
    setDraftPinned(false);
    setDraft(emptyDraft);
    setError("");
  };

  const saveNotice = async (status: NoticeStatus, pinned = draftPinned) => {
    if (!supabase || !schoolId || !canWrite || saving) return;
    setSaving(true);
    setError("");
    const { data: savedNoticeId, error: saveError } = await supabase.rpc("save_school_notice", {
      p_school_id: schoolId,
      p_notice_id: editingId,
      p_title: draft.title.trim(),
      p_body: draft.body.trim(),
      p_category: draft.category,
      p_audience: draft.audience,
      p_status: status,
      p_fee_target: draft.feeTarget,
      p_pinned: status === "published" && pinned,
    });
    setSaving(false);
    if (saveError) {
      setError(saveError.message || "The notice could not be saved.");
      return;
    }
    setCompose(false);
    setSelected(null);
    setEditingId(null);
    setDraftPinned(false);
    setDraft(emptyDraft);
    onNotify(status === "published"
      ? "Notice published in the school workspace."
      : "Notice saved as a draft.");
    await loadNotices();
    if (status === "published" && (draft.audience === "all_school" || draft.audience === "parents_guardians")
      && typeof savedNoticeId === "string") {
      await dispatchNoticeSms(savedNoticeId);
    }
  };

  const submitDraft = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void saveNotice("draft");
  };

  const updateNotice = async (notice: Notice, status: NoticeStatus, pinned: boolean) => {
    if (!supabase || !schoolId || !canWrite || saving) return;
    setSaving(true);
    setError("");
    const { error: updateError } = await supabase.rpc("save_school_notice", {
      p_school_id: schoolId,
      p_notice_id: notice.notice_id,
      p_title: notice.title,
      p_body: notice.body,
      p_category: notice.category,
      p_audience: notice.audience,
      p_status: status,
      p_fee_target: notice.fee_target ?? "all_parents",
      p_pinned: status === "published" && pinned,
    });
    setSaving(false);
    if (updateError) {
      setError(updateError.message || "The notice could not be updated.");
      return;
    }
    setSelected(null);
    onNotify(status === "archived" ? "Notice archived." : pinned ? "Notice pinned." : "Notice updated.");
    await loadNotices();
  };

  if (!schoolId) return <section className="notice-page"><div className="notice-empty"><FileText size={24}/><strong>Connect a school account</strong><span>Saved school notices will appear here.</span></div></section>;
  if (!canRead) return <section className="notice-page"><div className="notice-empty"><FileText size={24}/><strong>Access not available</strong><span>Your school membership does not include permission to read notices.</span></div></section>;

  return <section className="notice-page">
    <header className="notice-page-header">
      <div>
        <span className="notice-eyebrow">SCHOOL COMMUNICATION</span>
        <h1>Notices</h1>
        <p>Keep your school community informed with clear, organised announcements.</p>
      </div>
      <div className="notice-header-actions">
        <button className="notice-button notice-button-light" onClick={() => void loadNotices()} disabled={loading}>
          <RefreshCw size={15} className={loading ? "notice-spin" : ""}/> Refresh
        </button>
        {canWrite && <button className="notice-button notice-button-primary" onClick={() => openComposer()}>
          <Plus size={16}/> Create notice
        </button>}
      </div>
    </header>

    <div className="notice-overview">
      <div className="notice-overview-item"><span className="notice-overview-icon published"><Megaphone size={17}/></span><div><strong>{counts.published}</strong><span>Published</span></div></div>
      <div className="notice-overview-item"><span className="notice-overview-icon drafts"><FileText size={17}/></span><div><strong>{counts.draft}</strong><span>Drafts</span></div></div>
      <div className="notice-overview-item"><span className="notice-overview-icon pinned"><Pin size={17}/></span><div><strong>{counts.pinned}</strong><span>Pinned</span></div></div>
      <div className="notice-overview-item"><span className="notice-overview-icon drafts"><BellRing size={17}/></span><div><strong>{deliverySummary ? deliverySummary.eligible_recipients : "—"}</strong><span>SMS-eligible parents</span></div></div>
    </div>

    <section className="notice-sms-wallet">
      <div className="notice-sms-wallet-heading">
        <div><span className="notice-eyebrow">PREPAID SMS</span><h2>School SMS credits</h2><p>Buy only the credits your school needs. One credit covers one SMS segment.</p></div>
        <button className="notice-button notice-button-light" onClick={() => void loadNotices()} disabled={loading}><RefreshCw size={14}/> Refresh balance</button>
      </div>
      {smsWalletError ? <p className="notice-sms-error">{smsWalletError}</p> : <div className="notice-sms-balance">
        <div><strong>{smsWallet?.availableCredits.toLocaleString() ?? "—"}</strong><span>Available credits</span></div>
        <div><strong>{smsWallet?.reservedCredits.toLocaleString() ?? "—"}</strong><span>Reserved for sending</span></div>
        <div><strong>{smsWallet?.balanceCredits.toLocaleString() ?? "—"}</strong><span>Total remaining</span></div>
      </div>}
      {canWrite && smsWallet ? <div className="notice-sms-topup">
        <label htmlFor="sms-topup-quantity">Credits to purchase</label>
        <input id="sms-topup-quantity" type="number" min={smsWallet.minimumTopupCredits} max="1000000" step="1"
          value={smsTopupCredits} onChange={(event) => setSmsTopupCredits(event.target.value)} />
        <div className="notice-sms-price"><span>Price per SMS segment</span><strong>MWK {smsWallet.pricePerSmsSegmentMwk.toLocaleString()}</strong></div>
        <div className="notice-sms-price"><span>Total to pay</span><strong>MWK {(Math.max(0, Number(smsTopupCredits) || 0) * smsWallet.pricePerSmsSegmentMwk).toLocaleString()}</strong></div>
        <button className="notice-button notice-button-primary" onClick={() => void buySmsCredits()} disabled={buyingSms || !Number.isSafeInteger(Number(smsTopupCredits)) || Number(smsTopupCredits) < smsWallet.minimumTopupCredits || Number(smsTopupCredits) > 1000000}>
          {buyingSms ? <LoaderCircle className="notice-spin" size={14}/> : null} Buy SMS credits
        </button>
        <p className="notice-sms-footnote">Minimum top-up: {smsWallet.minimumTopupCredits.toLocaleString()} credits. Payment is processed through EduManager's central PayChangu account.</p>
      </div> : null}
      {smsWallet?.recentTransactions.length ? <div className="notice-sms-history">
        <h3>Recent SMS credit activity</h3>
        {smsWallet.recentTransactions.map((entry) => <div key={entry.id}>
          <span><strong>{entry.description}</strong><small>{new Date(entry.createdAt).toLocaleString()}</small></span>
          <strong className={entry.creditsDelta < 0 ? "spent" : "added"}>{entry.creditsDelta > 0 ? "+" : ""}{entry.creditsDelta.toLocaleString()} credits</strong>
        </div>)}
      </div> : null}
      <p className="notice-sms-footnote">Credits are added only after PayChangu confirms payment. Usage is deducted per SMS segment accepted by TumaSend.</p>
    </section>

    <div className="notice-content-panel">
      <div className="notice-controls">
        <div className="notice-status-tabs" role="tablist" aria-label="Notice status">
          {(["all", "published", "draft", "archived"] as const).map((value) => (
            <button key={value} role="tab" aria-selected={tab === value} className={tab === value ? "active" : ""}
              onClick={() => setTab(value)}>
              {value === "all" ? "All notices" : value[0].toUpperCase() + value.slice(1)}
              <span>{counts[value]}</span>
            </button>
          ))}
        </div>
        <div className="notice-filter-row">
          <label className="notice-search"><Search size={16}/><input aria-label="Search notices" placeholder="Search notices" value={query} onChange={(event) => setQuery(event.target.value)}/>{query && <button aria-label="Clear search" onClick={() => setQuery("")}><X size={14}/></button>}</label>
          <Select aria-label="Filter by category" value={category} onChange={(event) => setCategory(event.target.value as NoticeCategory | "all")}>
            {categories.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </Select>
          <Select aria-label="Filter by audience" value={audience} onChange={(event) => setAudience(event.target.value as NoticeAudience | "all")}>
            <option value="all">All audiences</option>
            {audiences.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </Select>
          {hasFilters && <button type="button" className="notice-button notice-button-light" onClick={clearFilters}><X size={14}/> Clear filters</button>}
        </div>
      </div>

      {error && <div className="notice-error"><strong>Something needs attention</strong><span>{error}</span></div>}

      {loading ? <WorkspaceContentSkeleton />
        : filtered.length === 0 ? <div className="notice-empty">
          <span className="notice-empty-icon"><BellRing size={22}/></span>
          <strong>{hasFilters ? "No matching notices" : "No notices yet"}</strong>
          <span>{hasFilters ? "Try changing your search or filters." : "Create the first announcement for your school community."}</span>
          {canWrite && !hasFilters && <button className="notice-button notice-button-primary" onClick={() => openComposer()}><Plus size={15}/> Create first notice</button>}
        </div> : <div className="notice-list">
          {filtered.map((notice) => <article className={"notice-card " + (notice.pinned ? "notice-card-pinned" : "")} key={notice.notice_id}>
            <div className={"notice-card-icon " + notice.category}>{notice.category === "urgent" ? <BellRing size={18}/> : <Megaphone size={18}/>}</div>
            <div className="notice-card-main">
              <div className="notice-card-heading">
                <div className="notice-card-title"><h2>{notice.title}</h2>{notice.pinned && <span className="notice-pin-label"><Pin size={11}/> Pinned</span>}</div>
                <span className={"notice-status-pill " + notice.notice_status}>{notice.notice_status}</span>
              </div>
              <p className="notice-card-excerpt">{excerpt(notice.body)}</p>
              <div className="notice-card-meta">
                <span><CalendarDays size={13}/>{displayDate(notice.published_at ?? notice.created_at)}</span>
                <span><Users size={13}/>{audienceLabel(notice.audience)}</span>
                {(notice.audience === "all_school" || notice.audience === "parents_guardians") && notice.fee_target !== "all_parents" && <span>{feeTargetLabel(notice.fee_target)}</span>}
                <span>By {notice.author_name}</span>
                <span className={"notice-category-label " + notice.category}>{categoryLabel(notice.category)}</span>
              </div>
            </div>
            <button className="notice-view-button" onClick={() => { setSelected(notice); setError(""); }} aria-label={"View " + notice.title}>
              <Eye size={15}/> View
            </button>
          </article>)}
        </div>}
      <footer className="notice-list-footer"><span>{filtered.length} of {items.length} notices</span><span>Notices are saved to this school's records.</span></footer>
    </div>

    <aside className="notice-delivery-note"><BellRing size={17}/><div><strong>Parent notification delivery</strong><p>Published whole-school and parent/guardian notices are added to the parent portal. EduManager also records SMS-eligible guardians who have explicitly opted in. {deliverySummary ? `${deliverySummary.awaiting_provider} awaiting provider; ${deliverySummary.queued} processing or awaiting confirmation; ${deliverySummary.sent} sent; ${deliverySummary.delivered} delivered; ${deliverySummary.failed} failed.` : "Delivery totals are not available right now."} Eligible guardians who have opted in may be queued through the school's configured SMS provider. Delivery can remain pending until the provider confirms it. Parents can view notices but cannot reply.</p></div></aside>

    {selected && <div className="notice-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setSelected(null); }}>
      <section className="notice-modal" role="dialog" aria-modal="true" aria-labelledby="notice-detail-title">
        <div className="notice-modal-heading">
          <div><span className={"notice-category-label " + selected.category}>{categoryLabel(selected.category)}</span><span className={"notice-status-pill " + selected.notice_status}>{selected.notice_status}</span>
            <h2 id="notice-detail-title">{selected.title}</h2><p>{displayDate(selected.published_at ?? selected.created_at)} · {selected.author_name}</p>
          </div>
          <button className="notice-modal-close" onClick={() => setSelected(null)} aria-label="Close" disabled={saving}><X size={19}/></button>
        </div>
        {error && <div className="notice-error"><span>{error}</span></div>}
        <div className="notice-modal-body">{selected.body}</div>
        <div className="notice-modal-audience"><Users size={15}/><span>Intended audience</span><strong>{audienceLabel(selected.audience)}</strong></div>
        {(selected.audience === "all_school" || selected.audience === "parents_guardians") && <div className="notice-modal-audience"><Users size={15}/><span>Parent fee filter</span><strong>{feeTargetLabel(selected.fee_target ?? "all_parents")}</strong></div>}
        <div className="notice-modal-actions">
          <button className="notice-button notice-button-light" onClick={() => setSelected(null)} disabled={saving}>Close</button>
          {canWrite && <button className="notice-button notice-button-light" onClick={() => openComposer(selected)} disabled={saving}><Pencil size={14}/> Edit</button>}
          {canWrite && selected.notice_status === "published" && (selected.audience === "all_school" || selected.audience === "parents_guardians") && <button className="notice-button notice-button-light" onClick={() => void dispatchNoticeSms(selected.notice_id)} disabled={dispatching || saving}>{dispatching ? <LoaderCircle className="notice-spin" size={14}/> : <Send size={14}/>} Send parent SMS</button>}
          {canWrite && selected.notice_status === "published" && <button className="notice-button notice-button-light" onClick={() => void updateNotice(selected, "published", !selected.pinned)} disabled={saving}><Pin size={14}/>{selected.pinned ? "Unpin" : "Pin"}</button>}
          {canWrite && selected.notice_status !== "archived" && <button className="notice-button notice-button-primary" onClick={() => void updateNotice(selected, "archived", false)} disabled={saving}><Archive size={14}/> Archive</button>}
        </div>
      </section>
    </div>}

    {compose && <div className="notice-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) closeComposer(); }}>
      <section className="notice-modal notice-compose-modal" role="dialog" aria-modal="true" aria-labelledby="notice-compose-title">
        <div className="notice-modal-heading">
          <div><span className="notice-eyebrow">SCHOOL COMMUNICATION</span><h2 id="notice-compose-title">{editingId ? "Edit notice" : "Create a notice"}</h2><p>Write the announcement and select who should see it.</p></div>
          <button className="notice-modal-close" onClick={closeComposer} aria-label="Close" disabled={saving}><X size={19}/></button>
        </div>
        <form ref={formRef} onSubmit={submitDraft} className="notice-form">
          <label>Notice title<input required minLength={3} maxLength={120} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="e.g. Sports day arrangements"/></label>
          <label>Message<textarea required minLength={10} maxLength={5000} rows={7} value={draft.body} onChange={(event) => setDraft({ ...draft, body: event.target.value })} placeholder="Write a clear message for your school community…"/></label>
          <div className="notice-form-grid">
            <label>Category<Select value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value as NoticeCategory })}>{categories.slice(1).map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select></label>
            <label>Intended audience<Select value={draft.audience} onChange={(event) => setDraft({ ...draft, audience: event.target.value as NoticeAudience, feeTarget: event.target.value === "students" || event.target.value === "teaching_staff" || event.target.value === "all_staff" ? "all_parents" : draft.feeTarget })}>{audiences.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select></label>
            <label>Parent fee filter<Select value={draft.feeTarget} disabled={draft.audience !== "all_school" && draft.audience !== "parents_guardians"} onChange={(event) => setDraft({ ...draft, feeTarget: event.target.value as NoticeFeeTarget })}>
              <option value="all_parents">All parents</option><option value="outstanding_balance">Outstanding fee balance</option><option value="paid_up">Fully paid fees</option>
            </Select></label>
          </div>
          {error && <div className="notice-error"><span>{error}</span></div>}
          <p className="notice-form-hint"><BellRing size={14}/> Publishing makes eligible notices visible in the parent portal and may queue SMS for guardians who have opted in, using the school's configured provider. Check delivery status for pending or failed messages.</p>
          <div className="notice-modal-actions">
            <button type="button" className="notice-button notice-button-light" onClick={closeComposer} disabled={saving}>Cancel</button>
            <button type="submit" className="notice-button notice-button-light" disabled={saving}>{saving ? <LoaderCircle className="notice-spin" size={14}/> : <Save size={14}/>} Save draft</button>
            <button type="button" className="notice-button notice-button-primary" disabled={saving} onClick={() => { if (formRef.current?.reportValidity()) void saveNotice("published"); }}>
              {saving ? <LoaderCircle className="notice-spin" size={14}/> : <Send size={14}/>} Publish notice
            </button>
          </div>
        </form>
      </section>
    </div>}
  </section>;
}

export default Notices;
