import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");
type Account = { id: string; account_code: string; account_name: string; system_key: string };
type Period = { id: string; name: string; period_start: string; period_end: string; status: string };
type Reconciliation = { id: string; account_id: string; financial_period_id: string; statement_start: string; statement_end: string; opening_balance: number; closing_balance: number; currency_code: string; source_type: string; status: string };
type StatementLine = { id: string; line_number: number; transaction_date: string; description: string; external_reference: string | null; signed_amount: number; matched_journal_line_id: string | null; ignored_at: string | null; ignored_reason: string | null };
type LedgerEntry = { id: string; entry_number: string; entry_date: string; description: string; source_type: string };
type LedgerLine = { id: string; journal_entry_id: string; line_number: number; description: string; debit: number; credit: number };
type ReconciliationEvent = { id: string; line_id: string | null; actor_user_id: string; event_type: string; reason: string | null; details: Record<string, unknown>; created_at: string };
type Workspace = { accounts: Account[]; periods: Period[]; reconciliations: Reconciliation[]; lines: StatementLine[]; ledgerEntries: LedgerEntry[]; ledgerLines: LedgerLine[]; matchedLedgerLineIds: string[]; events: ReconciliationEvent[] };
function record(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function money(value: number, currency: string) { try { return new Intl.NumberFormat("en-MW", { style: "currency", currency, maximumFractionDigits: 2 }).format(value); } catch { return currency + " " + value.toLocaleString("en-MW"); } }
function today() { return new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Blantyre" }); }


type CsvPreviewRow = { rowNumber: number; transactionDate: string; description: string; signedAmount: number; externalReference: string; error: string };
function parseCsvGrid(source: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const input = source.replace(/^\uFEFF/, "");
  for (let i=0;i<input.length;i++) {
    const ch=input[i];
    if (quoted) {
      if (ch === '"' && input[i+1] === '"') { cell+='"'; i++; }
      else if (ch === '"') quoted=false;
      else cell+=ch;
    } else if (ch === '"' && cell.length===0) quoted=true;
    else if (ch === ",") { row.push(cell); cell=""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i+1] === "\n") i++;
      row.push(cell); cell="";
      if (row.some(value=>value.trim()!=="")) rows.push(row);
      row=[];
    } else cell+=ch;
  }
  if (quoted) throw new Error("The CSV contains an unclosed quoted field.");
  if (cell.length || row.length) { row.push(cell); if (row.some(value=>value.trim()!=="")) rows.push(row); }
  return rows;
}
function parseCsvDate(value: string): string | null {
  const raw=value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const date=new Date(raw+"T00:00:00Z");
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0,10)===raw ? raw : null;
  }
  const local=raw.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (!local) return null;
  const day=Number(local[1]), month=Number(local[2]), year=Number(local[3]);
  const date=new Date(Date.UTC(year,month-1,day));
  return date.getUTCFullYear()===year && date.getUTCMonth()===month-1 && date.getUTCDate()===day
    ? date.toISOString().slice(0,10) : null;
}
function parseCsvMoney(value: string): number | null {
  const raw=value.trim().replace(/^(MWK|K|USD|ZAR)\s*/i,"").replace(/,/g,"").replace(/\s/g,"");
  if (!raw) return null;
  const negative=raw.startsWith("(") && raw.endsWith(")");
  const normalized=negative ? "-"+raw.slice(1,-1) : raw;
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const amount=Number(normalized);
  return Number.isFinite(amount) && Math.abs(amount)<100000000000000 ? amount : null;
}
function parseStatementCsv(source: string, start: string, end: string): CsvPreviewRow[] {
  const grid=parseCsvGrid(source);
  if (grid.length<2) throw new Error("The CSV needs a header row and at least one transaction.");
  if (grid.length>501) throw new Error("Import is limited to 500 statement rows per batch.");
  const headers=grid[0].map(value=>value.trim().toLowerCase().replace(/[_-]+/g," ").replace(/\s+/g," "));
  const find=(aliases: string[])=>headers.findIndex(header=>aliases.includes(header));
  const dateIndex=find(["date","transaction date","value date","posting date"]);
  const descriptionIndex=find(["description","details","narration","transaction details","particulars","memo"]);
  const amountIndex=find(["amount","transaction amount","signed amount"]);
  const debitIndex=find(["debit","withdrawal","money out"]);
  const creditIndex=find(["credit","deposit","money in"]);
  const referenceIndex=find(["reference","ref","transaction id","transaction reference","external reference"]);
  if (dateIndex<0 || descriptionIndex<0 || (amountIndex<0 && debitIndex<0 && creditIndex<0)) {
    throw new Error("Required columns not found. Include Date, Description and Amount, or separate Debit and Credit columns.");
  }
  const references=new Set<string>();
  return grid.slice(1).map((cells,index)=>{
    const get=(column:number)=>column<0?"":(cells[column]??"").trim();
    const transactionDate=parseCsvDate(get(dateIndex));
    const description=get(descriptionIndex);
    let amount:number|null=null;
    if(amountIndex>=0) { amount=parseCsvMoney(get(amountIndex)); if(amount===0) amount=null; }
    else {
      const debit=get(debitIndex), credit=get(creditIndex);
      const debitAmount=debit?parseCsvMoney(debit):0;
      const creditAmount=credit?parseCsvMoney(credit):0;
      if(debitAmount===null || creditAmount===null || (debitAmount!==0 && creditAmount!==0)) amount=null;
      else if(debitAmount!==0) amount=-Math.abs(debitAmount);
      else if(creditAmount!==0) amount=Math.abs(creditAmount);
    }
    const externalReference=get(referenceIndex);
    const problems:string[]=[];
    if(!transactionDate) problems.push("Invalid date (use YYYY-MM-DD or DD/MM/YYYY).");
    else if(transactionDate<start || transactionDate>end) problems.push("Date is outside this reconciliation period.");
    if(!description || description.length>500) problems.push("Description is missing or too long.");
    if(amount===null) problems.push("Amount is missing, invalid or has both debit and credit values.");
    if(externalReference.length>160) problems.push("Reference is longer than 160 characters.");
    if(externalReference && references.has(externalReference.toLocaleLowerCase("en"))) problems.push("Duplicate reference in this CSV.");
    if(externalReference) references.add(externalReference.toLocaleLowerCase("en"));
    return {rowNumber:index+2,transactionDate:transactionDate??get(dateIndex),description,signedAmount:amount??0,externalReference,error:problems.join(" ")};
  });
}

export default function FinanceReconciliation({ schoolId, accessToken, canRead, canWrite, currencyCode = "MWK" }: {
  schoolId: string; accessToken: string; canRead: boolean; canWrite: boolean; currencyCode?: string;
}) {
  const [workspace, setWorkspace] = useState<Workspace>({ accounts: [], periods: [], reconciliations: [], lines: [], ledgerEntries: [], ledgerLines: [], matchedLedgerLineIds: [], events: [] });
  const [activeId, setActiveId] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showCancelForm, setShowCancelForm] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [accountId, setAccountId] = useState("");
  const [periodId, setPeriodId] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [opening, setOpening] = useState("");
  const [closing, setClosing] = useState("");
  const [sourceName, setSourceName] = useState("");
  const [sessionSourceType, setSessionSourceType] = useState<"manual" | "csv_import">("manual");
  const [transactionDate, setTransactionDate] = useState(today());
  const [description, setDescription] = useState("");
  const [signedAmount, setSignedAmount] = useState("");
  const [externalReference, setExternalReference] = useState("");
  const [selectedLines, setSelectedLines] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [csvPreview, setCsvPreview] = useState<{ fileName: string; rows: CsvPreviewRow[] } | null>(null);
  const requestVersion = useRef(0);

  const active = workspace.reconciliations.find(item => item.id === activeId) ?? null;
  const load = useCallback(async (id?: string) => {
    const requestId = ++requestVersion.current;
    if (!canRead) { setWorkspace({ accounts: [], periods: [], reconciliations: [], lines: [], ledgerEntries: [], ledgerLines: [], matchedLedgerLineIds: [], events: [] }); return; }
    setLoading(true); setError("");
    try {
      const suffix = id ? `?reconciliationId=${encodeURIComponent(id)}` : "";
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/reconciliations${suffix}`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(record(body) && typeof body.message === "string" ? body.message : "Reconciliation workspace could not be loaded.");
      const data = record(body) && record(body.data) ? body.data : null;
      if (!data || !["accounts","periods","reconciliations","lines","ledgerEntries","ledgerLines","matchedLedgerLineIds","events"].every(key => Array.isArray(data[key]))) throw new Error("The reconciliation workspace response was incomplete.");
      if (requestId !== requestVersion.current) return;
      setWorkspace(data as unknown as Workspace);
      if (!id) {
        const first = (data.reconciliations as Reconciliation[]).find(row => row.status === "in_progress");
        if (first) setActiveId(first.id);
      }
    } catch (e) { if (requestId === requestVersion.current) setError(e instanceof Error ? e.message : "Reconciliation workspace could not be loaded."); }
    finally { if (requestId === requestVersion.current) setLoading(false); }
  }, [schoolId, accessToken, canRead]);

  useEffect(() => {
    setWorkspace({ accounts: [], periods: [], reconciliations: [], lines: [], ledgerEntries: [], ledgerLines: [], matchedLedgerLineIds: [], events: [] });
    setActiveId(""); setSelectedLines({}); setReasons({}); setCsvPreview(null); setShowCancelForm(false); setCancelReason(""); void load();
  }, [schoolId, accessToken, canRead, load]);

  useEffect(() => { if (activeId) void load(activeId); }, [activeId, load]);

  const entryById = useMemo(() => new Map(workspace.ledgerEntries.map(entry => [entry.id, entry])), [workspace.ledgerEntries]);
  const matchedLedgerIds = useMemo(() => new Set(workspace.matchedLedgerLineIds), [workspace.matchedLedgerLineIds]);
  const matchedCount = workspace.lines.filter(line => line.matched_journal_line_id).length;
  const ignoredCount = workspace.lines.filter(line => line.ignored_at).length;
  const unresolvedCount = workspace.lines.length - matchedCount - ignoredCount;
  const selectedAccount = workspace.accounts.find(item => item.id === accountId);
  const completionEvent = workspace.events.find(event => event.event_type === "completed");
  const completionDetails = completionEvent?.details ?? null;
  const unmatchedStatementLines = workspace.lines.filter(line => !line.matched_journal_line_id && !line.ignored_at);
  const unmatchedStatementIn = unmatchedStatementLines.filter(line => Number(line.signed_amount) > 0);
  const unmatchedStatementOut = unmatchedStatementLines.filter(line => Number(line.signed_amount) < 0);
  const unmatchedLedgerLines = workspace.ledgerLines.filter(line => !matchedLedgerIds.has(line.id));
  const unmatchedLedgerIn = unmatchedLedgerLines.filter(line => Number(line.debit) > Number(line.credit));
  const unmatchedLedgerOut = unmatchedLedgerLines.filter(line => Number(line.credit) > Number(line.debit));
  const ledgerMovement = workspace.ledgerLines.reduce((sum, line) => sum + Number(line.debit) - Number(line.credit), 0);
  const expectedLedgerClosing = Number(active?.opening_balance ?? 0) + ledgerMovement;
  const statementVariance = active ? Number(active.closing_balance) - expectedLedgerClosing : 0;
  const ageDays = (date: string) => Math.max(0, Math.floor((Date.parse(today() + "T00:00:00Z") - Date.parse(date + "T00:00:00Z")) / 86400000));


  async function post(path: string, payload: Record<string, unknown>, success: string) {
    if (!canWrite || busy) return false;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/${path}`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(record(body) && typeof body.message === "string" ? body.message : "The reconciliation action failed.");
      const alreadyImported = record(body) && record(body.data) && body.data.alreadyImported === true;
      setNotice(alreadyImported
        ? "This CSV was already imported. Existing statement rows were kept; no duplicates were added."
        : success);
      await load(activeId || undefined);
      return true;
    } catch (e) { setError(e instanceof Error ? e.message : "The reconciliation action failed."); return false; }
    finally { setBusy(false); }
  }

  async function createSession(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accountId || !periodId || !startDate || !endDate || !Number.isFinite(Number(opening)) || !Number.isFinite(Number(closing))) return;
    const ok = await post("reconciliations", {
      accountId, periodId, statementStart: startDate, statementEnd: endDate,
      openingBalance: Number(opening), closingBalance: Number(closing), currencyCode,
      sourceType: sessionSourceType, sourceName: sourceName.trim(),
    }, "Reconciliation session created.");
    if (ok) { setOpening(""); setClosing(""); setSourceName(""); setSessionSourceType("manual"); }
  }

  async function addStatementLine(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!active) return;
    const amount = Number(signedAmount);
    if (!Number.isFinite(amount) || amount === 0 || Math.abs(Math.round(amount * 100) - amount * 100) > 1e-7) return;
    const ok = await post(`reconciliations/${encodeURIComponent(active.id)}/lines`, {
      transactionDate, description: description.trim(), signedAmount: amount, externalReference: externalReference.trim(),
    }, "Statement line added.");
    if (ok) { setDescription(""); setSignedAmount(""); setExternalReference(""); }
  }

  async function previewCsv(file: File | undefined) {
    setCsvPreview(null); setError(""); setNotice("");
    if (!file || !active) return;
    if (!file.name.toLowerCase().endsWith(".csv")) { setError("Choose a .csv statement file."); return; }
    if (file.size > 5 * 1024 * 1024) { setError("CSV files must be 5 MB or smaller."); return; }
    try {
      const rows=parseStatementCsv(await file.text(),active.statement_start,active.statement_end);
      setCsvPreview({fileName:file.name,rows});
    } catch (e) { setError(e instanceof Error ? e.message : "The CSV could not be read."); }
  }

  async function importCsv() {
    if (!active || !csvPreview || csvPreview.rows.some(row=>row.error)) return;
    const rows=csvPreview.rows.map(({transactionDate,description,signedAmount,externalReference})=>({transactionDate,description,signedAmount,externalReference}));
    const ok=await post(`reconciliations/${encodeURIComponent(active.id)}/lines/import`,{lines:rows,fileName:csvPreview.fileName},`Imported ${rows.length} statement rows. The ledger was not changed.`);
    if(ok) setCsvPreview(null);
  }

  async function resolveLine(line: StatementLine, action: "match" | "ignore" | "unmatch") {
    if (!active) return;
    const reason = (reasons[line.id] ?? "").trim();
    const payload = action === "match" ? { journalLineId: selectedLines[line.id] } : { reason };
    if (action === "match" && !selectedLines[line.id]) return;
    if (action !== "match" && reason.length < 3) { setError("Enter a reason of at least 3 characters."); return; }
    const ok = await post(`reconciliations/${encodeURIComponent(active.id)}/lines/${encodeURIComponent(line.id)}/${action}`, payload,
      action === "match" ? "Statement line matched." : action === "ignore" ? "Statement line ignored with an audit reason." : "Statement line unmatched.");
    if (ok) setReasons(old => ({ ...old, [line.id]: "" }));
  }

  async function complete() {
    if (!active) return;
    await post(`reconciliations/${encodeURIComponent(active.id)}/complete`, {}, "Reconciliation completed. Check the ledger-to-statement variance before relying on the closing balance.");
  }

  async function cancelSession(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!active || active.status !== "in_progress" || cancelReason.trim().length < 3) return;
    const ok = await post(`reconciliations/${encodeURIComponent(active.id)}/cancel`, { reason: cancelReason.trim() },
      "Reconciliation session cancelled. Its statement lines and audit history have been preserved.");
    if (ok) { setShowCancelForm(false); setCancelReason(""); }
  }

  if (!canRead) return null;
  return <section className="fa-accounting-panel fa-reconciliation">
    <div className="fa-accounting-panel-heading"><div><h3>Bank & mobile-money reconciliation</h3><p>Match statement movements to posted cash, bank and mobile-money ledger entries without changing the ledger.</p></div><button type="button" onClick={() => void load(activeId || undefined)} disabled={loading}><RefreshCwIcon/> Refresh</button></div>
    {error && <div className="fa-accounting-alert error" role="alert">{error}</div>}
    {notice && <div className="fa-accounting-alert success" role="status">{notice}</div>}
    {canWrite && <form className="fa-period-form" onSubmit={createSession}>
      <label>Cash / bank / mobile-money account<select required value={accountId} onChange={e=>setAccountId(e.target.value)}><option value="">Choose account</option>{workspace.accounts.map(item=><option key={item.id} value={item.id}>{item.account_code} · {item.account_name}</option>)}</select></label>
      <label>Financial period<select required value={periodId} onChange={e=>setPeriodId(e.target.value)}><option value="">Choose period</option>{workspace.periods.filter(item=>item.status==="open").map(item=><option key={item.id} value={item.id}>{item.name} ({item.period_start} – {item.period_end})</option>)}</select></label>
      <label>Statement start<input type="date" required value={startDate} onChange={e=>setStartDate(e.target.value)}/></label>
      <label>Statement end<input type="date" required min={startDate || undefined} value={endDate} onChange={e=>setEndDate(e.target.value)}/></label>
      <label>Opening balance ({currencyCode})<input type="number" step="0.01" required value={opening} onChange={e=>setOpening(e.target.value)}/></label>
      <label>Closing balance ({currencyCode})<input type="number" step="0.01" required value={closing} onChange={e=>setClosing(e.target.value)}/></label>
      <label>Statement source type<select value={sessionSourceType} onChange={e=>setSessionSourceType(e.target.value as "manual" | "csv_import")}><option value="manual">Manual statement</option><option value="csv_import">CSV bank / mobile-money export</option></select></label>
      <label>Statement source<input maxLength={160} value={sourceName} onChange={e=>setSourceName(e.target.value)} placeholder="e.g. National Bank statement"/></label>
      <button disabled={busy || !selectedAccount}>{busy ? "Creating…" : "Start reconciliation"}</button>
    </form>}
    <div className="fa-reconciliation-session-list">
      <label>Reconciliation session<select value={activeId} onChange={e=>{setActiveId(e.target.value);setSelectedLines({});setReasons({});setCsvPreview(null);}}><option value="">Select a session</option>{workspace.reconciliations.map(item=><option key={item.id} value={item.id}>{item.statement_start} – {item.statement_end} · {workspace.accounts.find(a=>a.id===item.account_id)?.account_name ?? "Account"} · {item.status}</option>)}</select></label>
    </div>
    {workspace.reconciliations.length > 0 && <details className="fa-reconciliation-audit">
      <summary>Period reconciliation history ({workspace.reconciliations.length})</summary>
      <div className="fa-accounting-table-wrap"><table><thead><tr><th>ACCOUNT / PERIOD</th><th>STATEMENT RANGE</th><th>OPENING</th><th>CLOSING</th><th>STATUS</th></tr></thead><tbody>
        {workspace.reconciliations.map(item=><tr key={item.id}><td>{workspace.accounts.find(a=>a.id===item.account_id)?.account_name ?? "Account"}<small className="fa-payment-note">{workspace.periods.find(p=>p.id===item.financial_period_id)?.name ?? "Financial period"}</small></td><td>{item.statement_start} – {item.statement_end}</td><td>{money(Number(item.opening_balance),item.currency_code)}</td><td>{money(Number(item.closing_balance),item.currency_code)}</td><td>{item.status.replaceAll("_"," ")}</td></tr>)}
      </tbody></table></div>
    </details>}
    {active && <>
      <div className="fa-accounting-stats">
        <article><span>Statement lines</span><strong>{workspace.lines.length}</strong></article>
        <article><span>Matched</span><strong>{matchedCount}</strong></article>
        <article><span>Ignored with reason</span><strong>{ignoredCount}</strong></article>
        <article><span>Unresolved</span><strong>{unresolvedCount}</strong></article>
      </div>
      <p className="fa-payment-note">Statement opening: {money(Number(active.opening_balance), active.currency_code)} · Closing: {money(Number(active.closing_balance), active.currency_code)}. Positive statement amounts are money received; negative amounts are money paid out.</p>
      <div className="fa-finance-overview">
        <article><span>Unmatched statement deposits</span><strong>{money(unmatchedStatementIn.reduce((sum,line)=>sum+Number(line.signed_amount),0),active.currency_code)}</strong><small>{unmatchedStatementIn.length} transactions</small></article>
        <article><span>Unmatched statement payments</span><strong>{money(Math.abs(unmatchedStatementOut.reduce((sum,line)=>sum+Number(line.signed_amount),0)),active.currency_code)}</strong><small>{unmatchedStatementOut.length} transactions</small></article>
        <article><span>Outstanding ledger deposits</span><strong>{money(unmatchedLedgerIn.reduce((sum,line)=>sum+Number(line.debit)-Number(line.credit),0),active.currency_code)}</strong><small>{unmatchedLedgerIn.length} posted movements</small></article>
        <article><span>Outstanding ledger payments</span><strong>{money(unmatchedLedgerOut.reduce((sum,line)=>sum+Number(line.credit)-Number(line.debit),0),active.currency_code)}</strong><small>{unmatchedLedgerOut.length} posted movements</small></article>
        <article><span>Expected ledger closing</span><strong>{money(expectedLedgerClosing,active.currency_code)}</strong><small>Opening balance + posted ledger movements in this statement period</small></article>
        <article><span>Statement less expected ledger</span><strong>{money(statementVariance,active.currency_code)}</strong><small>{Math.abs(statementVariance)<0.005 ? (unmatchedStatementLines.length || unmatchedLedgerLines.length ? "Closing balances agree, but outstanding items still need review" : "Closing balances agree and no outstanding movements remain") : "Review timing items and unmatched movements"}</small></article>
      </div>
      {unmatchedLedgerLines.length > 0 && <div className="fa-accounting-table-wrap">
        <table><thead><tr><th>OUTSTANDING LEDGER MOVEMENT</th><th>JOURNAL</th><th>AMOUNT</th><th>AGE</th></tr></thead><tbody>
          {unmatchedLedgerLines.map(line=>{const entry=entryById.get(line.journal_entry_id);const movement=Number(line.debit)-Number(line.credit);const date=entry?.entry_date ?? active.statement_start;const age=ageDays(date);return <tr key={line.id}><td><strong>{date}</strong><small className="fa-payment-note">{entry?.description ?? line.description}</small></td><td>{entry?.entry_number ?? "Posted journal"}</td><td>{money(movement,active.currency_code)}</td><td>{age} days</td></tr>;})}
        </tbody></table>
      </div>}
      {unmatchedStatementLines.length > 0 && <div className="fa-accounting-table-wrap">
        <table><thead><tr><th>UNMATCHED STATEMENT ITEM</th><th>AMOUNT</th><th>AGE</th><th>AGEING</th></tr></thead><tbody>
          {unmatchedStatementLines.map(line=>{const age=ageDays(line.transaction_date);return <tr key={line.id}><td><strong>{line.transaction_date}</strong><small className="fa-payment-note">{line.description}</small></td><td>{money(Number(line.signed_amount),active.currency_code)}</td><td>{age} days</td><td>{age>=30?"30+ days":age>=14?"14–29 days":age>=7?"7–13 days":"0–6 days"}</td></tr>;})}
        </tbody></table>
      </div>}
      <p className="fa-payment-note">Variance is a diagnostic only. Outstanding ledger movements are posted cash-account journal lines not yet matched to a statement line. No adjustment or journal is created automatically.</p>

      {active.status === "in_progress" && canWrite && <div className="fa-period-form fa-reconciliation-csv">
        <label>Import bank / mobile-money CSV<input type="file" accept=".csv,text/csv" onChange={event=>{const file=event.target.files?.[0];event.target.value="";void previewCsv(file);}} disabled={busy}/></label>
        <p className="fa-payment-note">Supports Date, Description and Amount columns, or Date, Description, Debit and Credit. Dates: YYYY-MM-DD or DD/MM/YYYY. Positive amounts are money in; negative amounts are money out. Maximum 500 rows and 5 MB.</p>
        {csvPreview && <>
          <p className="fa-payment-note"><strong>{csvPreview.fileName}</strong> · {csvPreview.rows.length} rows · {csvPreview.rows.filter(row=>!row.error).length} valid · {csvPreview.rows.filter(row=>row.error).length} with errors</p>
          <div className="fa-accounting-table-wrap"><table><thead><tr><th>CSV ROW</th><th>DATE</th><th>DESCRIPTION</th><th>AMOUNT</th><th>REFERENCE</th><th>VALIDATION</th></tr></thead><tbody>
            {csvPreview.rows.map(row=><tr key={row.rowNumber}><td>{row.rowNumber}</td><td>{row.transactionDate}</td><td>{row.description}</td><td>{row.signedAmount ? money(row.signedAmount,active.currency_code) : "—"}</td><td>{row.externalReference || "—"}</td><td>{row.error || "Ready"}</td></tr>)}
          </tbody></table></div>
          <div className="fa-expense-form-actions"><button type="button" disabled={busy || csvPreview.rows.some(row=>row.error)} onClick={()=>void importCsv()}>{busy ? "Importing…" : `Import ${csvPreview.rows.length} rows`}</button><button type="button" disabled={busy} onClick={()=>setCsvPreview(null)}>Discard preview</button></div>
          {csvPreview.rows.some(row=>row.error) && <p className="fa-payment-note">Correct the CSV and select it again. Nothing has been imported.</p>}
        </>}
      </div>}
      {active.status === "in_progress" && canWrite && <form className="fa-period-form" onSubmit={addStatementLine}>
        <label>Transaction date<input type="date" required min={active.statement_start} max={active.statement_end} value={transactionDate} onChange={e=>setTransactionDate(e.target.value)}/></label>
        <label>Description<input required minLength={1} maxLength={500} value={description} onChange={e=>setDescription(e.target.value)}/></label>
        <label>Signed amount ({active.currency_code})<input type="number" step="0.01" required value={signedAmount} onChange={e=>setSignedAmount(e.target.value)} placeholder="Positive in, negative out"/></label>
        <label>External reference<input maxLength={160} value={externalReference} onChange={e=>setExternalReference(e.target.value)}/></label>
        <button disabled={busy}>{busy ? "Adding…" : "Add statement line"}</button>
      </form>}
      <div className="fa-accounting-table-wrap"><table><thead><tr><th>DATE / DESCRIPTION</th><th>REFERENCE</th><th>STATEMENT</th><th>LEDGER MATCH</th><th>RESOLUTION</th></tr></thead><tbody>
        {workspace.lines.map(line => {
          const candidates = workspace.ledgerLines.filter(ledger => !matchedLedgerIds.has(ledger.id)
            && Math.round((Number(ledger.debit)-Number(ledger.credit))*100) === Math.round(Number(line.signed_amount)*100));
          const matched = workspace.ledgerLines.find(ledger => ledger.id === line.matched_journal_line_id);
          const matchedEntry = matched ? entryById.get(matched.journal_entry_id) : null;
          return <tr key={line.id}>
            <td><strong>{line.transaction_date}</strong><small className="fa-payment-note">{line.description}</small></td>
            <td>{line.external_reference || "—"}</td>
            <td>{money(Number(line.signed_amount), active.currency_code)}</td>
            <td>{matched ? <><strong>{matchedEntry?.entry_number ?? "Journal entry"}</strong><small className="fa-payment-note">{matchedEntry?.entry_date} · {matchedEntry?.description}</small></> : line.ignored_at ? <span>Ignored: {line.ignored_reason}</span> : active.status === "in_progress" && canWrite ? <select value={selectedLines[line.id] ?? ""} onChange={e=>setSelectedLines(old=>({...old,[line.id]:e.target.value}))}><option value="">{candidates.length ? "Choose matching ledger movement" : "No exact-amount ledger candidates"}</option>{candidates.map(ledger=>{const entry=entryById.get(ledger.journal_entry_id);return <option key={ledger.id} value={ledger.id}>{entry?.entry_date} · {entry?.entry_number ?? "Journal"} · {money(Number(ledger.debit)-Number(ledger.credit),active.currency_code)} · {entry?.description ?? ledger.description}</option>;})}</select> : "Unmatched"}</td>
            <td>{active.status === "in_progress" && canWrite && !line.matched_journal_line_id && !line.ignored_at ? <div className="fa-payment-actions"><button type="button" disabled={busy || !selectedLines[line.id]} onClick={()=>void resolveLine(line,"match")}>Match</button><input aria-label="Reason for ignoring statement line" value={reasons[line.id] ?? ""} onChange={e=>setReasons(old=>({...old,[line.id]:e.target.value}))} placeholder="Reason to ignore"/><button type="button" disabled={busy || (reasons[line.id] ?? "").trim().length<3} onClick={()=>void resolveLine(line,"ignore")}>Ignore</button></div> : line.matched_journal_line_id && active.status === "in_progress" && canWrite ? <div className="fa-payment-actions"><input aria-label="Reason for removing match" value={reasons[line.id] ?? ""} onChange={e=>setReasons(old=>({...old,[line.id]:e.target.value}))} placeholder="Reason to unmatch"/><button type="button" disabled={busy || (reasons[line.id] ?? "").trim().length<3} onClick={()=>void resolveLine(line,"unmatch")}>Unmatch</button></div> : <span>{line.ignored_at ? "Ignored" : line.matched_journal_line_id ? "Matched" : "Pending"}</span>}</td>
          </tr>;
        })}
        {!workspace.lines.length && <tr><td colSpan={5} className="fa-accounting-empty">No statement lines have been entered for this session.</td></tr>}
      </tbody></table></div>
      {active.status === "in_progress" && canWrite && <div className="fa-expense-form-actions"><button type="button" disabled={busy || unresolvedCount>0 || workspace.lines.length===0} onClick={()=>void complete()}>{busy ? "Completing…" : "Complete reconciliation"}</button><span className="fa-payment-note">All lines must be matched or explicitly ignored, and statement opening + movements must equal the closing balance.</span></div>}
      {active.status === "in_progress" && canWrite && <>
        {!showCancelForm && <div className="fa-expense-form-actions"><button type="button" disabled={busy} onClick={() => setShowCancelForm(true)}>Cancel session</button></div>}
        {showCancelForm && <form className="fa-expense-form" onSubmit={cancelSession}>
          <h4>Cancel reconciliation session</h4>
          <p>The session will be closed without changing posted ledger entries. Its statement lines and audit history will remain available.</p>
          <label>Reason for cancellation<input required minLength={3} maxLength={400} value={cancelReason} onChange={e=>setCancelReason(e.target.value)} placeholder="Explain why this session is being cancelled"/></label>
          <div className="fa-expense-form-actions">
            <button type="button" disabled={busy} onClick={() => { setShowCancelForm(false); setCancelReason(""); }}>Keep session open</button>
            <button disabled={busy || cancelReason.trim().length<3}>{busy ? "Cancelling…" : "Confirm cancellation"}</button>
          </div>
        </form>}
      </>}
      {active.status === "completed" && <>
        <p className="fa-payment-note">This reconciliation is complete and locked. Original statement lines and match history remain available for audit.</p>
        {completionDetails && <div className="fa-finance-overview">
          <article><span>Statement closing balance</span><strong>{money(Number(completionDetails.statementClosingBalance ?? active.closing_balance),active.currency_code)}</strong></article>
          <article><span>Ledger closing balance</span><strong>{money(Number(completionDetails.ledgerClosingBalance ?? 0),active.currency_code)}</strong></article>
          <article><span>Ledger less statement</span><strong>{money(Number(completionDetails.ledgerMinusStatement ?? 0),active.currency_code)}</strong></article>
        </div>}
      </>}
      {workspace.events.length > 0 && <details className="fa-reconciliation-audit">
        <summary>Reconciliation audit history ({workspace.events.length})</summary>
        <div className="fa-accounting-table-wrap"><table><thead><tr><th>EVENT</th><th>DATE</th><th>ACTOR REFERENCE</th><th>REASON / DETAILS</th></tr></thead><tbody>
          {workspace.events.map(event=>{
            const detailSummary=Object.entries(event.details ?? {}).map(([key,value])=>{
              const label=key.replace(/([A-Z])/g," $1").replace(/^./,letter=>letter.toUpperCase());
              const display=typeof value==="object" && value!==null ? JSON.stringify(value) : String(value);
              return label + ": " + display;
            }).join(" · ");
            return <tr key={event.id}><td>{event.event_type.replaceAll("_"," ")}</td><td>{new Date(event.created_at).toLocaleString("en-MW")}</td><td title={event.actor_user_id}>{event.actor_user_id ? event.actor_user_id.slice(0,8) : "—"}</td><td>{event.reason || detailSummary || (event.line_id ? "Statement line " + event.line_id : "Session event")}</td></tr>;
          })}
        </tbody></table></div>
      </details>}
    </>}
    {loading && <p className="fa-accounting-empty">Loading reconciliation records…</p>}
  </section>;
}

function RefreshCwIcon() { return <span aria-hidden="true">↻</span>; }
