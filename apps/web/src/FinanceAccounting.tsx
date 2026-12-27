import { supabase } from "./supabase";
import FinanceFeeMappings from "./FinanceFeeMappings";
import FinanceFeePosting from "./FinanceFeePosting";
import FinanceReconciliation from "./FinanceReconciliation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { AlertCircle, BookOpen, CalendarDays, CheckCircle2, Plus, RefreshCw } from "lucide-react";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");

type Account = { id: string; account_code: string; account_name: string; account_type: string; normal_balance: string; allow_posting: boolean; is_active: boolean };
type Period = { id: string; name: string; period_start: string; period_end: string; status: "open" | "closed" | "locked"; closed_by?: string | null; closed_at?: string | null };
type Journal = { id: string; entry_number: string; entry_date: string; description: string; source_type: string; status: string; total_debit: number; total_credit: number };
type ManualRequest = { id: string; entry_date: string; description: string; status: "pending" | "approved" | "rejected"; created_by: string; reversal_of_id: string | null; rejection_reason: string | null; lines: { accountId: string; costCentreId?: string | null; description?: string | null; debit: number | string; credit: number | string }[] };
type TrialBalance = { account_id: string; account_code: string; account_name: string; account_type: string; debit_total: number; credit_total: number; net_debit_balance: number; net_credit_balance: number };
type Workspace = { accounts: Account[]; periods: Period[]; journals: Journal[]; trialBalance: TrialBalance[] };
type BudgetLine = { id: string; accountId: string; accountCode: string; accountName: string; costCentreId: string; costCentreCode: string; costCentreName: string; department: string; budgeted: number; actual: number; variance: number; utilizationPercent: number; notes: string };
type Budget = { id: string; name: string; periodId: string; periodName: string; periodStart: string; periodEnd: string; status: string; lines: BudgetLine[] };

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function money(value: number, currencyCode: string) { try { return new Intl.NumberFormat("en-MW", { style: "currency", currency: currencyCode, maximumFractionDigits: 2 }).format(value); } catch { return currencyCode + " " + value.toLocaleString("en-MW"); } }

export default function FinanceAccounting({ schoolId, accessToken, canRead, canWrite, canApprove, currencyCode = "MWK" }: {
  schoolId: string; accessToken: string; canRead: boolean; canWrite: boolean; canApprove: boolean; currencyCode?: string;
}) {
  const [workspace, setWorkspace] = useState<Workspace>({ accounts: [], periods: [], journals: [], trialBalance: [] });
  const activeScope = useRef({ schoolId, accessToken, canRead });
  activeScope.current = { schoolId, accessToken, canRead };
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [periodName, setPeriodName] = useState("");
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [showPeriodForm, setShowPeriodForm] = useState(false);
  const [confirmClosePeriod, setConfirmClosePeriod] = useState("");
  const [closeChecklistLoading, setCloseChecklistLoading] = useState(false);
  const [closeChecklistError, setCloseChecklistError] = useState("");
  const [openReconciliationCount, setOpenReconciliationCount] = useState<number | null>(null);
  const [periodReportsReviewed, setPeriodReportsReviewed] = useState(false);
  const [periodExceptionsReviewed, setPeriodExceptionsReviewed] = useState(false);
  const [entryPeriod, setEntryPeriod] = useState("");
  const [entryDate, setEntryDate] = useState(new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Blantyre" }));
  const [description, setDescription] = useState("");
  const [debitAccount, setDebitAccount] = useState("");
  const [creditAccount, setCreditAccount] = useState("");
  const [journalCostCentre, setJournalCostCentre] = useState("");
  const [entryAmount, setEntryAmount] = useState("");
  const [manualRequests, setManualRequests] = useState<ManualRequest[]>([]);
  const [reviewId, setReviewId] = useState("");
  const [reviewReason, setReviewReason] = useState("");
  const loadManualRequests = useCallback(async () => {
    if (!supabase || !canRead) { setManualRequests([]); return; }
    const { data, error: rpcError } = await supabase.rpc("list_school_manual_journal_requests", { p_school_id: schoolId });
    if (activeScope.current.schoolId !== schoolId || activeScope.current.accessToken !== accessToken) return;
    if (rpcError) { setError("Journal requests could not be loaded."); return; }
    setManualRequests(Array.isArray(data) ? data as ManualRequest[] : []);
  }, [schoolId, accessToken, canRead]);
  useEffect(() => { setManualRequests([]); setReviewId(""); setReviewReason(""); void loadManualRequests(); }, [loadManualRequests]);
  async function reviewManualRequest(id: string, decision: "approve" | "reject") {
    if (!supabase || !canApprove || busy || (decision === "reject" && reviewReason.trim().length < 3)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const { error: rpcError } = await supabase.rpc("review_school_manual_journal", {
        p_school_id: schoolId, p_request_id: id, p_decision: decision, p_reason: decision === "reject" ? reviewReason.trim() : null,
      });
      if (rpcError) throw new Error(rpcError.message);
      setReviewId(""); setReviewReason("");
      setNotice(decision === "approve" ? "Journal approved and posted." : "Journal request rejected.");
      await loadManualRequests(); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Journal review failed."); }
    finally { setBusy(false); }
  }
  const [reverseJournalId, setReverseJournalId] = useState("");
  const [reverseReason, setReverseReason] = useState("");
  const [reversePeriod, setReversePeriod] = useState("");
  const [reverseDate, setReverseDate] = useState("");
  const [statementPeriod, setStatementPeriod] = useState("");
  const [statements, setStatements] = useState<Record<string, unknown> | null>(null);
  const [statementsLoading, setStatementsLoading] = useState(false);
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [budgetsLoading, setBudgetsLoading] = useState(false);
  const [budgetName, setBudgetName] = useState("");
  const [budgetPeriod, setBudgetPeriod] = useState("");
  const [budgetLines, setBudgetLines] = useState([{ accountId: "", costCentreId: "", department: "", amount: "", notes: "" }]);
  const [costCentres, setCostCentres] = useState<{id:string;cost_centre_code:string;cost_centre_name:string}[]>([]);

  const load = useCallback(async () => {
    const requestSchoolId = schoolId;
    const requestAccessToken = accessToken;
    const requestCanRead = canRead;
    const isCurrent = () => activeScope.current.schoolId === requestSchoolId
      && activeScope.current.accessToken === requestAccessToken
      && activeScope.current.canRead === requestCanRead;
    if (!canRead) { setWorkspace({ accounts: [], periods: [], journals: [], trialBalance: [] }); setLoading(false); setError(""); return; }
    setLoading(true); setError("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(requestSchoolId)}/finance/accounting`, {
        headers: { Authorization: `Bearer ${requestAccessToken}`, Accept: "application/json" }, cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "Accounting records could not be loaded.");
      const data = isRecord(body) && isRecord(body.data) ? body.data : null;
      if (!data || !Array.isArray(data.accounts) || !Array.isArray(data.periods) || !Array.isArray(data.journals) || !Array.isArray(data.trialBalance)) {
        throw new Error("The accounting workspace response was incomplete.");
      }
      if (isCurrent()) {
        setWorkspace({
          accounts: data.accounts as Account[], periods: data.periods as Period[],
          journals: data.journals as Journal[], trialBalance: data.trialBalance as TrialBalance[],
        });
        const openPeriod = (data.periods as Period[]).find(period => period.status === "open");
        setEntryPeriod(openPeriod?.id ?? "");
      }
    } catch (e) {
      if (isCurrent()) setError(e instanceof Error ? e.message : "Accounting records could not be loaded.");
    } finally { if (isCurrent()) setLoading(false); }
  }, [schoolId, accessToken, canRead]);

  useEffect(() => { setWorkspace({ accounts: [], periods: [], journals: [], trialBalance: [] }); setEntryPeriod(""); setJournalCostCentre(""); setReverseJournalId(""); setReverseReason(""); setReversePeriod(""); setReverseDate(""); setStatementPeriod(""); setStatements(null); void load(); }, [load]);

  const postingAccounts = useMemo(() => workspace.accounts.filter(account => account.is_active && account.allow_posting), [workspace.accounts]);
  const openPeriods = workspace.periods.filter(period => period.status === "open");
  const totalDebits = workspace.trialBalance.reduce((sum, row) => sum + Number(row.debit_total || 0), 0);
  const totalCredits = workspace.trialBalance.reduce((sum, row) => sum + Number(row.credit_total || 0), 0);
  const balanceFor = (code: string, side: "debit" | "credit") => {
    const row = workspace.trialBalance.find(item => item.account_code === code);
    if (!row) return 0;
    return side === "debit"
      ? Number(row.net_debit_balance) - Number(row.net_credit_balance)
      : Number(row.net_credit_balance) - Number(row.net_debit_balance);
  };
  const cashAndEquivalents = balanceFor("1000","debit") + balanceFor("1010","debit") + balanceFor("1020","debit");
  const accountsReceivable = balanceFor("1100","debit");
  const accountsPayable = balanceFor("2000","credit");
  const totalIncome = workspace.trialBalance.filter(row => row.account_type === "income")
    .reduce((sum,row) => sum + Number(row.net_credit_balance || 0) - Number(row.net_debit_balance || 0),0);
  const totalExpenses = workspace.trialBalance.filter(row => row.account_type === "expense")
    .reduce((sum,row) => sum + Number(row.net_debit_balance || 0) - Number(row.net_credit_balance || 0),0);
  const operatingSurplus = totalIncome-totalExpenses;

  async function createPeriod(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!canWrite || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/accounting/periods`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ name: periodName.trim(), periodStart, periodEnd }),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The financial period could not be created.");
      setPeriodName(""); setPeriodStart(""); setPeriodEnd(""); setShowPeriodForm(false);
      setNotice("Financial period created."); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "The financial period could not be created."); }
    finally { setBusy(false); }
  }

  async function preparePeriodClose(period: Period) {
    if (!canWrite || busy || closeChecklistLoading || period.status !== "open") return;
    setConfirmClosePeriod(period.id);
    setCloseChecklistLoading(true);
    setCloseChecklistError("");
    setOpenReconciliationCount(null);
    setPeriodReportsReviewed(false);
    setPeriodExceptionsReviewed(false);
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/reconciliations`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      const data = isRecord(body) && isRecord(body.data) ? body.data : null;
      if (!response.ok || !data || !Array.isArray(data.reconciliations)) {
        throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "Reconciliation readiness could not be checked.");
      }
      const activeCount = (data.reconciliations as Record<string, unknown>[])
        .filter(row => row.financial_period_id === period.id && row.status === "in_progress").length;
      setOpenReconciliationCount(activeCount);
    } catch (e) {
      setCloseChecklistError(e instanceof Error ? e.message : "Reconciliation readiness could not be checked.");
    } finally {
      setCloseChecklistLoading(false);
    }
  }

  async function closePeriod(period: Period) {
    if (!canWrite || busy || period.status !== "open") return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/accounting/periods/${encodeURIComponent(period.id)}/close`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The financial period could not be closed.");
      setConfirmClosePeriod("");
      setNotice(`Financial period “${period.name}” closed. New entries can no longer be posted to it.`);
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "The financial period could not be closed."); }
    finally { setBusy(false); }
  }

  const loadCostCentres = useCallback(async () => {
    if (!canRead) { setCostCentres([]); return; }
    const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/cost-centres`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, cache: "no-store",
    });
    const body: unknown = await response.json().catch(() => null);
    const data = isRecord(body) && isRecord(body.data) ? body.data : null;
    if (!response.ok || !data || !Array.isArray(data.costCentres)) throw new Error("Cost centres could not be loaded.");
    setCostCentres(data.costCentres as {id:string;cost_centre_code:string;cost_centre_name:string}[]);
  }, [schoolId, accessToken, canRead]);

  const loadBudgets = useCallback(async () => {
    if (!canRead) { setBudgets([]); return; }
    setBudgetsLoading(true);
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/accounting/budgets`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "Budgets could not be loaded.");
      const data = isRecord(body) && isRecord(body.data) ? body.data : null;
      if (!data || !Array.isArray(data.budgets)) throw new Error("Budget workspace response was incomplete.");
      setBudgets(data.budgets as Budget[]);
    } catch (e) { setError(e instanceof Error ? e.message : "Budgets could not be loaded."); }
    finally { setBudgetsLoading(false); }
  }, [schoolId, accessToken, canRead]);

  useEffect(() => { setBudgets([]); setCostCentres([]); void loadBudgets(); void loadCostCentres().catch(e=>setError(e instanceof Error?e.message:"Cost centres could not be loaded.")); }, [loadBudgets,loadCostCentres]);

  async function createBudget(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const lines = budgetLines.map(line => ({ ...line, amount: Number(line.amount) }));
    if (!canWrite || busy || !budgetPeriod || !budgetName.trim() || !lines.length
      || lines.some(line => !line.accountId || !line.costCentreId || !line.department.trim() || !Number.isFinite(line.amount)
        || line.amount <= 0 || Math.round(line.amount * 100) !== line.amount * 100)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/accounting/budgets`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ budgetName: budgetName.trim(), periodId: budgetPeriod,
          lines: lines.map(line => ({ accountId: line.accountId, costCentreId: line.costCentreId, department: line.department.trim(), amount: line.amount, notes: line.notes.trim() })) }),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "Budget could not be created.");
      setBudgetName(""); setBudgetLines([{ accountId: "", costCentreId: "", department: "", amount: "", notes: "" }]);
      setNotice("Budget allocation saved as a draft."); await loadBudgets();
    } catch (e) { setError(e instanceof Error ? e.message : "Budget could not be created."); }
    finally { setBusy(false); }
  }

  async function loadStatements() {
    if (!canRead || !statementPeriod || statementsLoading) return;
    setStatementsLoading(true); setError("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/accounting/statements/${encodeURIComponent(statementPeriod)}`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "Financial statements could not be loaded.");
      const data = isRecord(body) && isRecord(body.data) ? body.data : null;
      if (!data || !isRecord(data.incomeStatement) || !isRecord(data.balanceSheet) || !isRecord(data.cashFlowStatement)) throw new Error("The financial statement response was incomplete.");
      setStatements(data);
    } catch (e) { setError(e instanceof Error ? e.message : "Financial statements could not be loaded."); }
    finally { setStatementsLoading(false); }
  }

  async function reverseJournal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || busy || !reverseJournalId || !reversePeriod || !reverseDate || reverseReason.trim().length < 3) return;
    setBusy(true); setError(""); setNotice("");
    try {
      if (!supabase) throw new Error("Journal reversal requests are unavailable.");
      const { error: rpcError } = await supabase.rpc("submit_school_manual_reversal", {
        p_school_id: schoolId, p_journal_id: reverseJournalId, p_period_id: reversePeriod,
        p_entry_date: reverseDate, p_reason: reverseReason.trim(), p_key: crypto.randomUUID(),
      });
      if (rpcError) throw new Error(rpcError.message);
      setReverseJournalId(""); setReverseReason(""); setReversePeriod(""); setReverseDate("");
      setNotice("Reversal submitted for independent approval."); await loadManualRequests(); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Journal reversal failed."); }
    finally { setBusy(false); }
  }

  async function postJournal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!canWrite || busy) return;
    const value = Number(entryAmount);
    if (!entryPeriod || !debitAccount || !creditAccount || debitAccount === creditAccount || !description.trim()
      || !Number.isFinite(value) || value <= 0 || Math.round(value * 100) !== value * 100
      || ((workspace.accounts.find(a=>a.id===debitAccount)?.account_type==="expense" || workspace.accounts.find(a=>a.id===creditAccount)?.account_type==="expense") && !journalCostCentre)) {
      setError("Choose an open period, two different accounts, a description, a valid amount and a cost centre for expense entries."); return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/accounting/journals`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          periodId: entryPeriod, entryDate, description: description.trim(), sourceType: "manual",
          idempotencyKey: crypto.randomUUID(),
          lines: [
            { accountId: debitAccount, description: description.trim(), debit: value, credit: 0, ...(workspace.accounts.find(a=>a.id===debitAccount)?.account_type==="expense" && journalCostCentre ? { costCentreId: journalCostCentre } : {}) },
            { accountId: creditAccount, description: description.trim(), debit: 0, credit: value, ...(workspace.accounts.find(a=>a.id===creditAccount)?.account_type==="expense" && journalCostCentre ? { costCentreId: journalCostCentre } : {}) },
          ],
        }),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The journal entry could not be posted.");
      setDescription(""); setEntryAmount(""); setDebitAccount(""); setCreditAccount("");
      setNotice("Journal submitted for independent approval."); await loadManualRequests(); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "The journal entry could not be posted."); }
    finally { setBusy(false); }
  }

  return <div className="fa-accounting">
    <div className="fa-accounting-heading"><div><h2>Accounting</h2><p>Chart of accounts, financial periods, journal entries and trial balance.</p></div><button type="button" onClick={() => void load()} disabled={loading}><RefreshCw size={15}/> Refresh</button></div>
    {error && <div className="fa-accounting-alert error" role="alert"><AlertCircle size={16}/>{error}</div>}
    {notice && <div className="fa-accounting-alert success" role="status"><CheckCircle2 size={16}/>{notice}</div>}
    <FinanceReconciliation schoolId={schoolId} accessToken={accessToken} canRead={canRead} canWrite={canWrite} currencyCode={currencyCode}/>
    {loading ? <div className="fa-accounting-empty">Loading accounting records…</div> : <>
      <div className="fa-accounting-stats">
        <article><span>Chart of accounts</span><strong>{workspace.accounts.length}</strong></article>
        <article><span>Open financial periods</span><strong>{openPeriods.length}</strong></article>
        <article><span>Journal entries</span><strong>{workspace.journals.length}</strong></article>
        <article><span>Trial balance status</span><strong>{Math.abs(totalDebits-totalCredits)<0.01 ? "Balanced" : "Review"}</strong></article>
      </div>
      <div className="fa-finance-overview"><p className="fa-finance-overview-note">Ledger figures include posted journal entries only. Student fee collections and existing payroll are not yet automatically posted into this ledger.</p>
        <article><span>Cash & equivalents · ledger</span><strong>{money(cashAndEquivalents,currencyCode)}</strong></article>
        <article><span>Student receivables · ledger</span><strong>{money(accountsReceivable,currencyCode)}</strong></article>
        <article><span>Accounts payable · ledger</span><strong>{money(accountsPayable,currencyCode)}</strong></article>
        <article><span>Posted income</span><strong>{money(totalIncome,currencyCode)}</strong></article>
        <article><span>Posted expenses</span><strong>{money(totalExpenses,currencyCode)}</strong></article>
        <article><span>Posted operating surplus</span><strong>{money(operatingSurplus,currencyCode)}</strong></article>
      </div>
      <section className="fa-accounting-panel">
        <div className="fa-accounting-panel-heading"><div><h3><CalendarDays size={17}/> Financial periods</h3><p>Entries can only be posted inside an open period.</p></div>{canWrite && <button type="button" onClick={()=>setShowPeriodForm(v=>!v)}><Plus size={15}/>{showPeriodForm ? "Close" : "New period"}</button>}</div>
        {showPeriodForm && <form className="fa-period-form" onSubmit={createPeriod}>
          <label>Period name<input required minLength={2} maxLength={100} value={periodName} onChange={e=>setPeriodName(e.target.value)} placeholder="e.g. 2027 Financial Year"/></label>
          <label>Start date<input required type="date" value={periodStart} onChange={e=>setPeriodStart(e.target.value)}/></label>
          <label>End date<input required type="date" min={periodStart || undefined} value={periodEnd} onChange={e=>setPeriodEnd(e.target.value)}/></label>
          <button disabled={busy}>{busy ? "Creating…" : "Create period"}</button>
        </form>}
        {workspace.periods.length ? <div className="fa-accounting-table-wrap"><table><thead><tr><th>PERIOD</th><th>START</th><th>END</th><th>STATUS</th><th>CLOSED BY / DATE</th><th>ACTION</th></tr></thead><tbody>{workspace.periods.map(period=><tr key={period.id}><td>{period.name}</td><td>{period.period_start}</td><td>{period.period_end}</td><td><span className={"fa-status "+period.status}>{period.status}</span></td><td>{period.closed_at ? <span title={period.closed_by ?? ""}>{period.closed_by ? period.closed_by.slice(0,8) : "Recorded"} · {new Date(period.closed_at).toLocaleString("en-MW")}</span> : "—"}</td><td>{canWrite && period.status === "open" && <button type="button" disabled={busy || closeChecklistLoading} onClick={()=>void preparePeriodClose(period)}>Review closure</button>}</td></tr>)}</tbody></table></div> : <p className="fa-accounting-empty">No financial periods have been created yet.</p>}
        {confirmClosePeriod && (() => {
          const period=workspace.periods.find(item=>item.id===confirmClosePeriod);
          if (!period) return null;
          const trialBalanceReady=Math.abs(totalDebits-totalCredits)<0.01;
          const reconciliationReady=openReconciliationCount===0;
          const checklistReady=!closeChecklistLoading && !closeChecklistError && reconciliationReady && trialBalanceReady && periodReportsReviewed && periodExceptionsReviewed;
          return <div className="fa-accounting-alert" role="group" aria-label="Financial period closure checklist">
            <h4>Pre-closure review · {period.name}</h4>
            <p>Review these controls before permanently closing this period. Closing blocks new postings and reconciliation changes.</p>
            {closeChecklistLoading ? <p>Checking outstanding reconciliations…</p> : closeChecklistError ? <p role="alert">{closeChecklistError}</p> : <>
              <p>{reconciliationReady ? "✓ No unfinished bank or mobile-money reconciliations for this period." : `⚠ ${openReconciliationCount} reconciliation session(s) still in progress. Complete them before closing.`}</p>
              <p>{trialBalanceReady ? "✓ Current ledger trial balance debits and credits agree." : "⚠ Current ledger trial balance does not balance. Investigate before closing."}</p>
              <label><input type="checkbox" checked={periodReportsReviewed} onChange={e=>setPeriodReportsReviewed(e.target.checked)}/> I have reviewed this period’s financial statements and balances.</label>
              <label><input type="checkbox" checked={periodExceptionsReviewed} onChange={e=>setPeriodExceptionsReviewed(e.target.checked)}/> I have reviewed outstanding items, adjustments and supporting records.</label>
            </>}
            <div className="fa-period-confirm">
              <button type="button" disabled={!checklistReady || busy} onClick={()=>void closePeriod(period)}>{busy ? "Closing…" : "Confirm period closure"}</button>
              <button type="button" disabled={busy} onClick={()=>{setConfirmClosePeriod("");setOpenReconciliationCount(null);setCloseChecklistError("");}}>Cancel</button>
            </div>
          </div>;
        })()}
      </section>
      <section className="fa-accounting-panel">
        <div className="fa-accounting-panel-heading"><div><h3><BookOpen size={17}/> Chart of accounts</h3><p>School-specific account codes and posting classifications.</p></div></div>
        {workspace.accounts.length ? <div className="fa-accounting-table-wrap"><table><thead><tr><th>CODE</th><th>ACCOUNT</th><th>TYPE</th><th>NORMAL BALANCE</th><th>POSTING</th></tr></thead><tbody>{workspace.accounts.map(account=><tr key={account.id}><td>{account.account_code}</td><td>{account.account_name}</td><td>{account.account_type}</td><td>{account.normal_balance}</td><td>{account.allow_posting && account.is_active ? "Enabled" : "Disabled"}</td></tr>)}</tbody></table></div> : <p className="fa-accounting-empty">The chart of accounts will appear after the accounting migration is applied.</p>}
      </section>
      <section className="fa-accounting-panel">
        <div className="fa-accounting-panel-heading"><div><h3>Trial balance</h3><p>Posted journal activity only. Reversed entries are excluded.</p></div></div>
        {workspace.trialBalance.length ? <div className="fa-accounting-table-wrap"><table><thead><tr><th>ACCOUNT</th><th>DEBITS</th><th>CREDITS</th><th>DEBIT BALANCE</th><th>CREDIT BALANCE</th></tr></thead><tbody>{workspace.trialBalance.map(row=><tr key={row.account_id}><td><strong>{row.account_code}</strong> · {row.account_name}</td><td>{money(Number(row.debit_total),currencyCode)}</td><td>{money(Number(row.credit_total),currencyCode)}</td><td>{money(Number(row.net_debit_balance),currencyCode)}</td><td>{money(Number(row.net_credit_balance),currencyCode)}</td></tr>)}</tbody><tfoot><tr><th>TOTAL</th><th>{money(totalDebits,currencyCode)}</th><th>{money(totalCredits,currencyCode)}</th><th colSpan={2}>{Math.abs(totalDebits-totalCredits)<0.01 ? "Debits equal credits" : "Debits and credits do not balance"}</th></tr></tfoot></table></div> : <p className="fa-accounting-empty">No posted journal activity is available yet.</p>}
      </section>
      <section className="fa-accounting-panel">
        <div className="fa-accounting-panel-heading"><div><h3>Financial statements</h3><p>Ledger-based income statement and cumulative balance sheet. Only posted journals are included.</p></div></div>
        <div className="fa-journal-form">
          <label>Reporting period<select value={statementPeriod} onChange={e=>{setStatementPeriod(e.target.value);setStatements(null);}}><option value="">Choose a financial period</option>{workspace.periods.map(period=><option key={period.id} value={period.id}>{period.name}</option>)}</select></label>
          <div className="fa-journal-submit"><button type="button" disabled={!statementPeriod || statementsLoading} onClick={()=>void loadStatements()}>{statementsLoading ? "Loading…" : "Generate statements"}</button></div>
        </div>
        {statements && (() => {
          const income = statements.incomeStatement as Record<string, unknown>;
          const balance = statements.balanceSheet as Record<string, unknown>;
          const cashFlow = statements.cashFlowStatement as Record<string, unknown>;
          const incomeLines = Array.isArray(income.income) ? income.income as Record<string, unknown>[] : [];
          const expenseLines = Array.isArray(income.expenses) ? income.expenses as Record<string, unknown>[] : [];
          const balanceLines = Array.isArray(balance.accounts) ? balance.accounts as Record<string, unknown>[] : [];
          return <div className="fa-accounting-table-wrap">
            <h4>Income statement · {isRecord(statements.period) ? String(statements.period.name) : ""}</h4>
            <table><thead><tr><th>INCOME</th><th>AMOUNT</th></tr></thead><tbody>
              {incomeLines.map(line=><tr key={String(line.accountId)}><td>{String(line.code)} · {String(line.name)}</td><td>{money(Number(line.amount),currencyCode)}</td></tr>)}
              <tr><th>Total income</th><th>{money(Number(income.totalIncome),currencyCode)}</th></tr>
            </tbody></table>
            <table><thead><tr><th>EXPENSES</th><th>AMOUNT</th></tr></thead><tbody>
              {expenseLines.map(line=><tr key={String(line.accountId)}><td>{String(line.code)} · {String(line.name)}</td><td>{money(Number(line.amount),currencyCode)}</td></tr>)}
              <tr><th>Total expenses</th><th>{money(Number(income.totalExpenses),currencyCode)}</th></tr>
              <tr><th>Net result for period</th><th>{money(Number(income.netResult),currencyCode)}</th></tr>
            </tbody></table>
            <h4>Balance sheet · cumulative to period end</h4>
            <table><thead><tr><th>ACCOUNT</th><th>TYPE</th><th>BALANCE</th></tr></thead><tbody>
              {balanceLines.map(line=><tr key={String(line.accountId)}><td>{String(line.code)} · {String(line.name)}</td><td>{String(line.type)}</td><td>{money(Number(line.amount),currencyCode)}</td></tr>)}
              <tr><th colSpan={2}>Total assets</th><th>{money(Number(balance.assets),currencyCode)}</th></tr>
              <tr><th colSpan={2}>Total liabilities</th><th>{money(Number(balance.liabilities),currencyCode)}</th></tr>
              <tr><th colSpan={2}>Equity (including retained results)</th><th>{money(Number(balance.totalEquityIncludingResults),currencyCode)}</th></tr>
              <tr><th colSpan={2}>Balance check</th><th>{balance.balanced === true ? "Balanced" : "Needs review"}</th></tr>
            </tbody></table>
            <p className="fa-accounting-empty">The balance sheet carries cumulative income less expenses as retained results; no year-end closing entry is assumed.</p>
            <h4>Cash flow statement · {isRecord(statements.period) ? String(statements.period.name) : ""}</h4>
            {(["operating","investing","financing"] as const).map(section=>{
              const group = isRecord(cashFlow[section]) ? cashFlow[section] as Record<string, unknown> : {};
              const rows = Array.isArray(group.accounts) ? group.accounts as Record<string, unknown>[] : [];
              const label = section.charAt(0).toUpperCase()+section.slice(1);
              return <div key={section}>
                <h4>{label} activities</h4>
                <table><thead><tr><th>ACCOUNT</th><th>INFLOWS</th><th>OUTFLOWS</th><th>NET</th></tr></thead><tbody>
                  {rows.map(line=><tr key={String(line.accountId)}><td>{String(line.code)} · {String(line.name)}</td><td>{money(Number(line.inflows),currencyCode)}</td><td>{money(Number(line.outflows),currencyCode)}</td><td>{money(Number(line.net),currencyCode)}</td></tr>)}
                  <tr><th>Total {section}</th><th>{money(Number(group.inflows),currencyCode)}</th><th>{money(Number(group.outflows),currencyCode)}</th><th>{money(Number(group.net),currencyCode)}</th></tr>
                </tbody></table>
              </div>;
            })}
            <table><tbody>
              <tr><th>Opening cash and cash equivalents</th><td>{money(Number(cashFlow.openingCash),currencyCode)}</td></tr>
              <tr><th>Net change in cash</th><td>{money(Number(cashFlow.netChange),currencyCode)}</td></tr>
              <tr><th>Closing cash and cash equivalents</th><td>{money(Number(cashFlow.closingCash),currencyCode)}</td></tr>
              <tr><th>Cash flow reconciliation</th><td>{cashFlow.reconciles === true ? "Reconciled" : "Needs review"}</td></tr>
            </tbody></table>
            <p className="fa-accounting-empty">Cash movements are classified from posted ledger activity. Transfers between the school's cash, bank and mobile-money accounts are excluded from operating, investing and financing flows.</p>
          </div>;
        })()}
      </section>
      <section className="fa-accounting-panel">
        <div className="fa-accounting-panel-heading"><div><h3>Budgets and spending control</h3><p>Allocate spending by expense account and department, then compare posted ledger actuals against the budget for the financial period.</p></div><button type="button" disabled={budgetsLoading} onClick={()=>{void loadBudgets();void loadCostCentres().catch(e=>setError(e instanceof Error?e.message:"Cost centres could not be loaded."));}}><RefreshCw size={15}/> Refresh</button></div>
        {canWrite && <form className="fa-journal-form" onSubmit={createBudget}>
          <label>Budget name<input required minLength={2} maxLength={120} value={budgetName} onChange={e=>setBudgetName(e.target.value)} placeholder="e.g. 2027 operating budget"/></label>
          <label>Financial period<select required value={budgetPeriod} onChange={e=>setBudgetPeriod(e.target.value)}><option value="">Choose an open period</option>{openPeriods.map(period=><option key={period.id} value={period.id}>{period.name}</option>)}</select></label>
          {budgetLines.map((line,index)=><div className="fa-budget-line" key={index}>
            <label>Expense account<select required value={line.accountId} onChange={e=>setBudgetLines(current=>current.map((item,i)=>i===index?{...item,accountId:e.target.value}:item))}><option value="">Choose expense account</option>{postingAccounts.filter(account=>account.account_type==="expense").map(account=><option key={account.id} value={account.id}>{account.account_code} · {account.account_name}</option>)}</select></label>
            <label>Cost centre<select required value={line.costCentreId} onChange={e=>{const centre=costCentres.find(x=>x.id===e.target.value);setBudgetLines(current=>current.map((item,i)=>i===index?{...item,costCentreId:e.target.value,department:centre?.cost_centre_name??""}:item));}}><option value="">Choose cost centre</option>{costCentres.map(centre=><option key={centre.id} value={centre.id}>{centre.cost_centre_code} · {centre.cost_centre_name}</option>)}</select></label>
            <label>Allocated amount ({currencyCode})<input required type="number" min="0.01" step="0.01" value={line.amount} onChange={e=>setBudgetLines(current=>current.map((item,i)=>i===index?{...item,amount:e.target.value}:item))}/></label>
            <label>Notes<input maxLength={500} value={line.notes} onChange={e=>setBudgetLines(current=>current.map((item,i)=>i===index?{...item,notes:e.target.value}:item))} placeholder="Optional allocation notes"/></label>
            {budgetLines.length>1 && <button type="button" disabled={busy} onClick={()=>setBudgetLines(current=>current.filter((_,i)=>i!==index))}>Remove line</button>}
          </div>)}
          <div className="fa-journal-submit"><button type="button" disabled={busy || budgetLines.length>=100} onClick={()=>setBudgetLines(current=>[...current,{accountId:"",costCentreId:"",department:"",amount:"",notes:""}])}>Add another allocation</button> <button disabled={busy || !openPeriods.length || !postingAccounts.some(a=>a.account_type==="expense") || !costCentres.length}>{busy ? "Saving…" : "Save budget"}</button></div>
        </form>}
        {budgetsLoading ? <p className="fa-accounting-empty">Loading budgets…</p> : budgets.length ? budgets.map(budget=><div key={budget.id} className="fa-accounting-table-wrap">
          <h4>{budget.name} · {budget.periodName} <span>{budget.status}</span></h4>
          <table><thead><tr><th>COST CENTRE</th><th>EXPENSE ACCOUNT</th><th>BUDGET</th><th>ACTUAL</th><th>REMAINING</th><th>USED</th></tr></thead><tbody>
            {budget.lines.map(line=><tr key={line.id}><td>{line.costCentreCode} · {line.costCentreName}</td><td>{line.accountCode} · {line.accountName}</td><td>{money(Number(line.budgeted),currencyCode)}</td><td>{money(Number(line.actual),currencyCode)}</td><td>{money(Number(line.variance),currencyCode)}</td><td>{Number(line.utilizationPercent).toFixed(1)}%</td></tr>)}
          </tbody><tfoot><tr><th colSpan={2}>TOTAL</th><th>{money(budget.lines.reduce((n,l)=>n+Number(l.budgeted),0),currencyCode)}</th><th>{money(budget.lines.reduce((n,l)=>n+Number(l.actual),0),currencyCode)}</th><th>{money(budget.lines.reduce((n,l)=>n+Number(l.variance),0),currencyCode)}</th><th>—</th></tr></tfoot></table>
        </div>) : <p className="fa-accounting-empty">No budgets have been created for this school yet.</p>}
      </section>
      <FinanceFeeMappings schoolId={schoolId} accessToken={accessToken} canRead={canRead} canWrite={canWrite} accounts={workspace.accounts} />
      <FinanceFeePosting schoolId={schoolId} accessToken={accessToken} canRead={canRead} canWrite={canWrite} periods={workspace.periods} accounts={workspace.accounts} onPosted={() => void load()} />
      {canWrite && <section className="fa-accounting-panel">
        <div className="fa-accounting-panel-heading"><div><h3>Submit a manual journal</h3><p>An independent reviewer must approve the balanced entry before it reaches the ledger.</p></div></div>
        <form className="fa-journal-form" onSubmit={postJournal}>
          <label>Financial period<select required value={entryPeriod} onChange={e=>setEntryPeriod(e.target.value)}><option value="">Choose an open period</option>{openPeriods.map(period=><option key={period.id} value={period.id}>{period.name}</option>)}</select></label>
          <label>Entry date<input required type="date" value={entryDate} onChange={e=>setEntryDate(e.target.value)}/></label>
          <label>Description<input required minLength={3} maxLength={500} value={description} onChange={e=>setDescription(e.target.value)} placeholder="Reason for this journal entry"/></label>
          <label>Debit account<select required value={debitAccount} onChange={e=>setDebitAccount(e.target.value)}><option value="">Choose account</option>{postingAccounts.map(account=><option key={account.id} value={account.id}>{account.account_code} · {account.account_name}</option>)}</select></label>
          <label>Cost centre (required for expense entries)<select value={journalCostCentre} onChange={e=>setJournalCostCentre(e.target.value)}><option value="">Choose cost centre</option>{costCentres.map(centre=><option key={centre.id} value={centre.id}>{centre.cost_centre_code} · {centre.cost_centre_name}</option>)}</select></label>
          <label>Credit account<select required value={creditAccount} onChange={e=>setCreditAccount(e.target.value)}><option value="">Choose account</option>{postingAccounts.map(account=><option key={account.id} value={account.id}>{account.account_code} · {account.account_name}</option>)}</select></label>
          <label>Amount ({currencyCode})<input required type="number" min="0.01" step="0.01" value={entryAmount} onChange={e=>setEntryAmount(e.target.value)}/></label>
          <div className="fa-journal-submit"><button disabled={busy || !openPeriods.length || !postingAccounts.length}>{busy ? "Submitting…" : "Submit for approval"}</button></div>
        </form>
      </section>}
      <section className="fa-accounting-panel">
        <div className="fa-accounting-panel-heading"><div><h3>Manual journal requests</h3><p>Requests do not affect the ledger until independently approved.</p></div></div>
        {manualRequests.length ? <div className="fa-accounting-table-wrap"><table><thead><tr><th>DATE</th><th>DESCRIPTION</th><th>DEBIT TOTAL</th><th>STATUS</th><th>REVIEW</th></tr></thead><tbody>
          {manualRequests.map(req => <tr key={req.id}><td>{req.entry_date}</td><td>{req.description}{req.reversal_of_id && <p>Reversal request</p>}
            <details><summary>Journal lines</summary>{req.lines.map((line, i) => {
              const account = workspace.accounts.find(a => a.id === line.accountId);
              return <p key={i}>{account ? account.account_code + " · " + account.account_name : line.accountId} · Dr {money(Number(line.debit), currencyCode)} / Cr {money(Number(line.credit), currencyCode)}{line.costCentreId && <><br/>Cost centre: {line.costCentreId}</>}{line.description && <><br/>{line.description}</>}</p>;
            })}</details>{req.rejection_reason && <p>{req.rejection_reason}</p>}</td>
            <td>{money(req.lines.reduce((sum, line) => sum + Number(line.debit), 0), currencyCode)}</td><td>{req.status}</td>
            <td>{canApprove && req.status === "pending" && <><button type="button" disabled={busy} onClick={() => void reviewManualRequest(req.id, "approve")}>Approve &amp; post</button>
              <button type="button" disabled={busy} onClick={() => { setReviewId(req.id); setReviewReason(""); }}>Reject</button>
              {reviewId === req.id && <div><input aria-label="Rejection reason" placeholder="Rejection reason" minLength={3} maxLength={500} value={reviewReason} onChange={e => setReviewReason(e.target.value)}/>
                <button type="button" disabled={busy || reviewReason.trim().length < 3} onClick={() => void reviewManualRequest(req.id, "reject")}>Confirm rejection</button>
                <button type="button" onClick={() => setReviewId("")}>Cancel</button></div>}</>}</td></tr>)}
        </tbody></table></div> : <p className="fa-accounting-empty">No manual journal requests.</p>}
      </section>
      {canWrite && reverseJournalId && <section className="fa-accounting-panel">
        <div className="fa-accounting-panel-heading"><div><h3>Reverse manual journal</h3><p>An independent reviewer must approve the opposite entry. The original is preserved.</p></div></div>
        <form className="fa-journal-form" onSubmit={reverseJournal}>
          <label>Financial period<select required value={reversePeriod} onChange={e=>setReversePeriod(e.target.value)}><option value="">Choose an open period</option>{openPeriods.map(period=><option key={period.id} value={period.id}>{period.name}</option>)}</select></label>
          <label>Reversal date<input required type="date" value={reverseDate} onChange={e=>setReverseDate(e.target.value)}/></label>
          <label>Reason<input required minLength={3} maxLength={400} value={reverseReason} onChange={e=>setReverseReason(e.target.value)} placeholder="Why is this entry being reversed?"/></label>
          <div className="fa-journal-submit"><button disabled={busy || !openPeriods.length}>Submit reversal for approval</button> <button type="button" disabled={busy} onClick={()=>{setReverseJournalId("");setReverseReason("");}}>Cancel</button></div>
        </form>
      </section>}
      <section className="fa-accounting-panel">
        <div className="fa-accounting-panel-heading"><div><h3>Recent journal entries</h3><p>Latest 100 school journal records.</p></div></div>
        {workspace.journals.length ? <div className="fa-accounting-table-wrap"><table><thead><tr><th>ENTRY</th><th>DATE</th><th>DESCRIPTION</th><th>SOURCE</th><th>DEBIT</th><th>CREDIT</th><th>STATUS</th><th>ACTION</th></tr></thead><tbody>{workspace.journals.map(journal=><tr key={journal.id}><td>{journal.entry_number}</td><td>{journal.entry_date}</td><td>{journal.description}</td><td>{journal.source_type}</td><td>{money(Number(journal.total_debit),currencyCode)}</td><td>{money(Number(journal.total_credit),currencyCode)}</td><td>{journal.status}</td><td>{canWrite && journal.source_type === "manual" && journal.status === "posted" && <button type="button" disabled={busy} onClick={()=>{setReverseJournalId(journal.id);setReverseReason("");setReversePeriod("");setReverseDate("");}}>Reverse</button>}</td></tr>)}</tbody></table></div> : <p className="fa-accounting-empty">No journal entries have been posted yet.</p>}
      </section>
    </>}
  </div>;
}
