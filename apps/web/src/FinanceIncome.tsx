import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { AlertCircle, CheckCircle2, Plus, RefreshCw } from "lucide-react";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");
type Account = { id: string; account_code: string; account_name: string; system_key?: string | null };
type IncomeRecord = {
  id: string; income_number: string; income_source: string; description: string; income_date: string;
  amount: number; currency_code: string; income_account_id: string; deposit_account_id: string;
  payment_method: string; reference: string | null; notes: string | null; journal_entry_id: string;
  reversed_at: string | null; reversal_journal_entry_id: string | null; reversal_reason: string | null;
  reversal_cash_effect_confirmed: boolean;
};
type Workspace = { incomeRecords: IncomeRecord[]; incomeAccounts: Account[]; depositAccounts: Account[] };
function record(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function money(amount: number, currency: string) {
  try { return new Intl.NumberFormat("en-MW", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount); }
  catch { return currency + " " + amount.toLocaleString("en-MW"); }
}
function today() { return new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Blantyre" }); }

export default function FinanceIncome({ schoolId, accessToken, canRead, canWrite, currencyCode = "MWK" }: {
  schoolId: string; accessToken: string; canRead: boolean; canWrite: boolean; currencyCode?: string;
}) {
  const [workspace, setWorkspace] = useState<Workspace>({ incomeRecords: [], incomeAccounts: [], depositAccounts: [] });
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [incomeSource, setIncomeSource] = useState("grant");
  const [description, setDescription] = useState("");
  const [incomeDate, setIncomeDate] = useState(today());
  const [amount, setAmount] = useState("");
  const [incomeAccount, setIncomeAccount] = useState("");
  const [depositAccount, setDepositAccount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [reversingIncomeId, setReversingIncomeId] = useState("");
  const [reversalDate, setReversalDate] = useState(today());
  const [reversalReason, setReversalReason] = useState("");
  const [confirmCashEffect, setConfirmCashEffect] = useState(false);
  const scope = useRef({ schoolId, accessToken, canRead });
  scope.current = { schoolId, accessToken, canRead };

  const load = useCallback(async () => {
    const sid = schoolId, token = accessToken, allowed = canRead;
    const current = () => scope.current.schoolId === sid && scope.current.accessToken === token && scope.current.canRead === allowed;
    if (!allowed) { setWorkspace({ incomeRecords: [], incomeAccounts: [], depositAccounts: [] }); return; }
    setLoading(true); setError("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(sid)}/finance/income`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(record(body) && typeof body.message === "string" ? body.message : "Income records could not be loaded.");
      const data = record(body) && record(body.data) ? body.data : null;
      if (!data || !Array.isArray(data.incomeRecords) || !Array.isArray(data.incomeAccounts) || !Array.isArray(data.depositAccounts)) {
        throw new Error("The income workspace response was incomplete.");
      }
      if (![data.incomeRecords,data.incomeAccounts,data.depositAccounts].every(rows=>rows.every(record))) throw new Error("The income workspace contains an invalid record.");
      if (current()) {
        const incomeAccounts = data.incomeAccounts as unknown as Account[];
        const depositAccounts = data.depositAccounts as unknown as Account[];
        setWorkspace(data as unknown as Workspace);
        setIncomeAccount(old=>incomeAccounts.some(a=>a.id===old)?old:incomeAccounts[0]?.id??"");
        setDepositAccount(old=>depositAccounts.some(a=>a.id===old)?old:depositAccounts[0]?.id??"");
      }
    } catch (e) { if (current()) setError(e instanceof Error ? e.message : "Income records could not be loaded."); }
    finally { if (current()) setLoading(false); }
  }, [schoolId, accessToken, canRead]);

  useEffect(() => {
    setWorkspace({ incomeRecords: [], incomeAccounts: [], depositAccounts: [] }); setError(""); setNotice(""); setConfirmCashEffect(false); void load();
  }, [load]);

  async function createIncome(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || busy) return;
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0 || Math.round(value*100)!==value*100) { setError("Enter a valid amount with no more than two decimal places."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/income`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ incomeSource, description, incomeDate, amount: value, currencyCode,
          incomeAccountId: incomeAccount, depositAccountId: depositAccount, paymentMethod, reference, notes }),
      });
      const body: unknown = await response.json().catch(()=>null);
      if (!response.ok) throw new Error(record(body) && typeof body.message==="string" ? body.message : "Income could not be recorded.");
      setNotice("Income recorded and posted to the accounting ledger.");
      setDescription(""); setAmount(""); setReference(""); setNotes(""); setShowForm(false);
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Income could not be recorded."); }
    finally { setBusy(false); }
  }

  async function reverseIncome(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || busy || !reversingIncomeId || !reversalDate || !confirmCashEffect || reversalReason.trim().length < 3) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/income/${encodeURIComponent(reversingIncomeId)}/reverse`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ reversalDate, reason: reversalReason.trim(), confirmCashEffect }),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(record(body) && typeof body.message === "string" ? body.message : "The income receipt could not be reversed.");
      setReversingIncomeId(""); setReversalReason(""); setConfirmCashEffect(false);
      setNotice("Income receipt reversed. Any posted cash/bank entry was reversed; EduManager did not physically refund money.");
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "The income receipt could not be reversed."); }
    finally { setBusy(false); }
  }

  if (!canRead) return null;
  const total = workspace.incomeRecords.reduce((sum,item)=>sum+item.amount,0);
  const incomeName = (id:string) => workspace.incomeAccounts.find(a=>a.id===id)?.account_name ?? "Income account";
  const depositName = (id:string) => workspace.depositAccounts.find(a=>a.id===id)?.account_name ?? "Deposit account";
  return <section className="fa-income">
    <div className="fa-expense-heading"><div><h2>Income management</h2><p>Record grants, donations, rentals and other non-fee income. Each receipt posts a balanced journal.</p></div><button type="button" onClick={()=>void load()} disabled={loading}><RefreshCw size={14}/> Refresh</button></div>
    {error && <div role="alert" className="fa-accounting-alert error"><AlertCircle size={15}/>{error}</div>}
    {notice && <div role="status" className="fa-accounting-alert success"><CheckCircle2 size={15}/>{notice}</div>}
    <div className="fa-expense-metrics"><div><span>Income receipts</span><strong>{workspace.incomeRecords.length}</strong></div><div><span>Total recorded</span><strong>{money(total,currencyCode)}</strong></div><div><span>Posting status</span><strong>Ledger posted</strong></div></div>
    {canWrite && <div className="fa-expense-actions"><button type="button" onClick={()=>setShowForm(v=>!v)}><Plus size={14}/> Record income</button></div>}
    {showForm && canWrite && <form className="fa-expense-form" onSubmit={createIncome}>
      <h3>Record income received</h3>
      <p>Only record money already received. The selected deposit account is debited and the selected income account is credited immediately.</p>
      <div className="fa-expense-form-grid">
        <label>Income source<select value={incomeSource} onChange={e=>setIncomeSource(e.target.value)}><option value="grant">Grant</option><option value="donation">Donation</option><option value="rental">Rental income</option><option value="investment">Investment income</option><option value="other">Other income</option></select></label>
        <label>Description<input required minLength={3} maxLength={500} value={description} onChange={e=>setDescription(e.target.value)} placeholder="e.g. Community education grant"/></label>
        <label>Income date<input required type="date" value={incomeDate} onChange={e=>setIncomeDate(e.target.value)}/></label>
        <label>Amount ({currencyCode})<input required type="number" min="0.01" step="0.01" value={amount} onChange={e=>setAmount(e.target.value)}/></label>
        <label>Income account<select required value={incomeAccount} onChange={e=>setIncomeAccount(e.target.value)}><option value="">Choose income account</option>{workspace.incomeAccounts.map(a=><option key={a.id} value={a.id}>{a.account_code} · {a.account_name}</option>)}</select></label>
        <label>Deposit into<select required value={depositAccount} onChange={e=>setDepositAccount(e.target.value)}><option value="">Choose cash / bank account</option>{workspace.depositAccounts.map(a=><option key={a.id} value={a.id}>{a.account_code} · {a.account_name}</option>)}</select></label>
        <label>Payment method<select value={paymentMethod} onChange={e=>{const method=e.target.value;setPaymentMethod(method);const key=method==="cash"?"cash_on_hand":method==="bank_transfer"||method==="cheque"?"bank_accounts":method==="airtel_money"||method==="mpamba"?"mobile_money_clearing":"";const match=workspace.depositAccounts.find(a=>a.system_key===key);if(match)setDepositAccount(match.id);}}><option value="bank_transfer">Bank transfer</option><option value="cash">Cash</option><option value="airtel_money">Airtel Money</option><option value="mpamba">Mpamba</option><option value="cheque">Cheque</option><option value="other">Other</option></select></label>
        <label>Reference<input value={reference} onChange={e=>setReference(e.target.value)} placeholder="Bank / receipt reference"/></label>
      </div>
      <label className="fa-income-notes">Notes<input value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Optional details"/></label>
      <div className="fa-expense-form-actions"><button type="button" onClick={()=>setShowForm(false)} disabled={busy}>Cancel</button><button disabled={busy||!incomeAccount||!depositAccount}>{busy?"Posting…":"Record and post income"}</button></div>
    </form>}
    {loading ? <p className="fa-accounting-empty">Loading income records…</p> : <div className="fa-accounting-table-wrap"><table><thead><tr><th>RECEIPT</th><th>DATE</th><th>SOURCE</th><th>DESCRIPTION</th><th>INCOME ACCOUNT</th><th>DEPOSIT ACCOUNT</th><th>AMOUNT</th><th>JOURNAL</th><th>STATUS</th>{canWrite&&<th>ACTION</th>}</tr></thead><tbody>
      {workspace.incomeRecords.map(item=><tr key={item.id}><td><strong>{item.income_number}</strong></td><td>{item.income_date}</td><td>{item.income_source}</td><td>{item.description}{item.reference&&<small className="fa-payment-note">{item.reference}</small>}</td><td>{incomeName(item.income_account_id)}</td><td>{depositName(item.deposit_account_id)}</td><td>{money(item.amount,item.currency_code)}</td><td>{item.journal_entry_id ? "Posted" : "Missing"}</td><td>{item.reversed_at ? "Reversed" : "Active"}</td>{canWrite&&<td>{item.reversed_at ? <span>Reversed</span> : <button type="button" onClick={()=>{setReversingIncomeId(item.id);setReversalDate(today());setReversalReason("");setConfirmCashEffect(false);}}>Reverse</button>}</td>}</tr>)}
      {!workspace.incomeRecords.length && <tr><td colSpan={canWrite ? 10 : 9} className="fa-accounting-empty">No non-fee income has been recorded yet.</td></tr>}
    </tbody></table></div>}
    {reversingIncomeId && canWrite && <form className="fa-expense-form" onSubmit={reverseIncome}>
      <h3>Reverse income receipt</h3>
      <p>This posts the opposite of the original income journal: it reduces the cash, bank or mobile-money balance and reverses the income. EduManager does not physically refund money. Only proceed if no funds were received for this income or the funds were actually returned; do not use this to reclassify income that was received and retained.</p>
      <div className="fa-expense-form-grid">
        <label>Reversal date<input required type="date" value={reversalDate} onChange={e=>setReversalDate(e.target.value)}/></label>
        <label>Reason<input required minLength={3} maxLength={400} value={reversalReason} onChange={e=>setReversalReason(e.target.value)} placeholder="Explain why this receipt is being reversed"/></label>
      </div>
      <label className="fa-reversal-confirm"><input type="checkbox" checked={confirmCashEffect} onChange={e=>setConfirmCashEffect(e.target.checked)}/> I confirm no funds were received for this income, or the funds were returned, so reversing the cash/bank ledger is correct.</label>
      <div className="fa-expense-form-actions"><button type="button" disabled={busy} onClick={()=>{setReversingIncomeId("");setConfirmCashEffect(false);}}>Cancel</button><button disabled={busy||!confirmCashEffect||reversalReason.trim().length<3}>{busy?"Reversing…":"Post reversal"}</button></div>
    </form>}
  </section>;
}
