import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { AlertCircle, CheckCircle2, Plus, RefreshCw } from "lucide-react";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");
type Supplier = { id: string; supplier_name: string; contact_name?: string | null; phone?: string | null; status: string };
type Account = { id: string; account_code: string; account_name: string; system_key?: string | null };
type CostCentre = { id: string; cost_centre_code: string; cost_centre_name: string; description?: string; is_active: boolean };
type Expense = {
  id: string; expense_number: string; supplier_id: string | null; description: string; expense_date: string;
  due_date: string | null; amount: number; currency_code: string; expense_account_id: string; cost_centre_id: string; status: string;
  reference: string | null; notes: string | null; rejection_reason: string | null; payment_method: string | null;
  payment_reference: string | null; paid_at: string | null; reversal_reason?: string | null; reversed_at?: string | null;
  payment_reversal_cash_effect_confirmed?: boolean | null;
};
type Workspace = { suppliers: Supplier[]; expenses: Expense[]; expenseAccounts: Account[]; paymentAccounts: Account[]; costCentres: CostCentre[] };
function record(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function money(amount: number, currency: string) {
  try { return new Intl.NumberFormat("en-MW", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount); }
  catch { return currency + " " + amount.toLocaleString("en-MW"); }
}
function today() { return new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Blantyre" }); }

export default function FinanceExpenses({ schoolId, accessToken, canRead, canWrite, currencyCode = "MWK" }: {
  schoolId: string; accessToken: string; canRead: boolean; canWrite: boolean; currencyCode?: string;
}) {
  const [workspace, setWorkspace] = useState<Workspace>({ suppliers: [], expenses: [], expenseAccounts: [], paymentAccounts: [], costCentres: [] });
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showSupplier, setShowSupplier] = useState(false);
  const [showExpense, setShowExpense] = useState(false);
  const [supplierName, setSupplierName] = useState("");
  const [supplierContact, setSupplierContact] = useState("");
  const [supplierPhone, setSupplierPhone] = useState("");
  const [supplierEmail, setSupplierEmail] = useState("");
  const [expenseSupplier, setExpenseSupplier] = useState("");
  const [description, setDescription] = useState("");
  const [expenseDate, setExpenseDate] = useState(today());
  const [dueDate, setDueDate] = useState("");
  const [amount, setAmount] = useState("");
  const [expenseAccount, setExpenseAccount] = useState("");
  const [expenseCostCentre, setExpenseCostCentre] = useState("");
  const [showCostCentre, setShowCostCentre] = useState(false);
  const [costCentreCode, setCostCentreCode] = useState("");
  const [costCentreName, setCostCentreName] = useState("");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [reviewExpense, setReviewExpense] = useState<Expense | null>(null);
  const [reviewReason, setReviewReason] = useState("");
  const [payExpense, setPayExpense] = useState<Expense | null>(null);
  const [paymentAccount, setPaymentAccount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [paymentDate, setPaymentDate] = useState(today());
  const [paymentReference, setPaymentReference] = useState("");
  const [reversingExpense, setReversingExpense] = useState<Expense | null>(null);
  const [reversalReason, setReversalReason] = useState("");
  const [reversalDate, setReversalDate] = useState(today());
  const [confirmCashEffect, setConfirmCashEffect] = useState(false);
  const scope = useRef({ schoolId, accessToken, canRead });
  scope.current = { schoolId, accessToken, canRead };

  const load = useCallback(async () => {
    const sid = schoolId, token = accessToken, allowed = canRead;
    const current = () => scope.current.schoolId === sid && scope.current.accessToken === token && scope.current.canRead === allowed;
    if (!allowed) { setWorkspace({ suppliers: [], expenses: [], expenseAccounts: [], paymentAccounts: [], costCentres: [] }); return; }
    setLoading(true); setError("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(sid)}/finance/expenses`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(record(body) && typeof body.message === "string" ? body.message : "Expense records could not be loaded.");
      const data = record(body) && record(body.data) ? body.data : null;
      if (!data || !Array.isArray(data.suppliers) || !Array.isArray(data.expenses)
        || !Array.isArray(data.expenseAccounts) || !Array.isArray(data.paymentAccounts) || !Array.isArray(data.costCentres)) throw new Error("The expense workspace response was incomplete.");
      const valid = (rows: unknown[]) => rows.every(record);
      if (![data.suppliers, data.expenses, data.expenseAccounts, data.paymentAccounts, data.costCentres].every(valid)) throw new Error("The expense workspace contains an invalid record.");
      if (current()) {
        const expenseAccounts = data.expenseAccounts as unknown as Account[];
        const paymentAccounts = data.paymentAccounts as unknown as Account[];
        setWorkspace(data as unknown as Workspace);
        setExpenseAccount(old => expenseAccounts.some(a => a.id === old) ? old : expenseAccounts[0]?.id ?? "");
        setPaymentAccount(old => paymentAccounts.some(a => a.id === old) ? old : paymentAccounts[0]?.id ?? "");
        const centres = data.costCentres as unknown as CostCentre[];
        setExpenseCostCentre(old => centres.some(x => x.id === old) ? old : centres[0]?.id ?? "");
      }
    } catch (e) { if (current()) setError(e instanceof Error ? e.message : "Expense records could not be loaded."); }
    finally { if (current()) setLoading(false); }
  }, [schoolId, accessToken, canRead]);

  useEffect(() => {
    setWorkspace({ suppliers: [], expenses: [], expenseAccounts: [], paymentAccounts: [], costCentres: [] });
    setReviewExpense(null); setPayExpense(null); setReversingExpense(null); setConfirmCashEffect(false); setError(""); setNotice("");
    void load();
  }, [load]);

  async function submit(path: string, payload: Record<string, unknown>, success: string) {
    if (!canWrite || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/${path}`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(record(body) && typeof body.message === "string" ? body.message : "The finance action could not be completed.");
      setNotice(success); await load(); return true;
    } catch (e) { setError(e instanceof Error ? e.message : "The finance action could not be completed."); return false; }
    finally { setBusy(false); }
  }

  async function addSupplier(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await submit("suppliers", { supplierName, contactName: supplierContact, phone: supplierPhone, email: supplierEmail }, "Supplier added.");
    if (ok) { setSupplierName(""); setSupplierContact(""); setSupplierPhone(""); setSupplierEmail(""); setShowSupplier(false); }
  }
  async function addExpense(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0 || Math.round(value * 100) !== value * 100) { setError("Enter a valid amount with no more than two decimal places."); return; }
    const ok = await submit("expenses", {
      supplierId: expenseSupplier || null, description, expenseDate, dueDate: dueDate || null,
      amount: value, currencyCode, expenseAccountId: expenseAccount, costCentreId: expenseCostCentre, reference, notes,
    }, "Expense submitted for approval.");
    if (ok) { setDescription(""); setAmount(""); setReference(""); setNotes(""); setDueDate(""); setExpenseSupplier(""); setShowExpense(false); }
  }
  async function addCostCentre(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await submit("cost-centres", { code: costCentreCode, name: costCentreName }, "Cost centre created.");
    if (ok) { setCostCentreCode(""); setCostCentreName(""); setShowCostCentre(false); }
  }
  async function review(decision: "approve" | "reject") {
    if (!reviewExpense) return;
    const ok = await submit(`expenses/${encodeURIComponent(reviewExpense.id)}/review`, { decision, reason: reviewReason }, decision === "approve" ? "Expense approved and posted to accounts payable." : "Expense rejected.");
    if (ok) { setReviewExpense(null); setReviewReason(""); }
  }
  async function pay() {
    if (!payExpense) return;
    const ok = await submit(`expenses/${encodeURIComponent(payExpense.id)}/pay`, {
      paymentAccountId: paymentAccount, paymentMethod, paidAt: paymentDate, paymentReference,
    }, "Expense payment recorded and posted to the ledger.");
    if (ok) { setPayExpense(null); setPaymentReference(""); }
  }
  async function reverseExpenseNow() {
    if (!reversingExpense || (reversingExpense.status === "paid" && !confirmCashEffect)) return;
    const ok = await submit("expenses/" + encodeURIComponent(reversingExpense.id) + "/reverse", {
      reversalDate, reason: reversalReason.trim(),
      confirmCashEffect: reversingExpense.status === "paid" ? confirmCashEffect : false,
    }, "Expense reversed. The original ledger entries remain in the audit history.");
    if (ok) { setReversingExpense(null); setReversalReason(""); setConfirmCashEffect(false); }
  }

  if (!canRead) return null;
  const supplierNameFor = (id: string | null) => workspace.suppliers.find(s => s.id === id)?.supplier_name ?? "Direct / no supplier";
  const accountNameFor = (id: string) => workspace.expenseAccounts.find(a => a.id === id)?.account_name ?? "Expense account";
  const pending = workspace.expenses.filter(e => e.status === "pending_approval").length;
  const payable = workspace.expenses.filter(e => e.status === "approved").reduce((sum,e)=>sum+e.amount,0);
  const paid = workspace.expenses.filter(e => e.status === "paid").reduce((sum,e)=>sum+e.amount,0);

  return <section className="fa-expenses">
    <div className="fa-expense-heading"><div><h2>Expenses & suppliers</h2><p>Record costs, review requests and pay approved suppliers through the accounting ledger.</p></div><button type="button" onClick={()=>void load()} disabled={loading}><RefreshCw size={14}/> Refresh</button></div>
    {error && <div role="alert" className="fa-accounting-alert error"><AlertCircle size={15}/>{error}</div>}
    {notice && <div role="status" className="fa-accounting-alert success"><CheckCircle2 size={15}/>{notice}</div>}
    <div className="fa-expense-metrics">
      <div><span>Awaiting approval</span><strong>{pending}</strong></div>
      <div><span>Approved · unpaid</span><strong>{money(payable,currencyCode)}</strong></div>
      <div><span>Paid expenses</span><strong>{money(paid,currencyCode)}</strong></div>
    </div>
    {canWrite && <div className="fa-expense-actions">
      <button type="button" onClick={()=>setShowExpense(v=>!v)}><Plus size={14}/> Record expense</button>
      <button type="button" onClick={()=>setShowSupplier(v=>!v)}><Plus size={14}/> Add supplier</button>
      <button type="button" onClick={()=>setShowCostCentre(v=>!v)}><Plus size={14}/> Add cost centre</button>
    </div>}
    {showCostCentre && canWrite && <form className="fa-expense-form" onSubmit={addCostCentre}>
      <h3>New cost centre</h3><p>Cost centres identify which school department or activity is responsible for a transaction.</p>
      <div className="fa-expense-form-grid"><label>Code<input required minLength={2} maxLength={24} pattern="[A-Za-z0-9_-]+" value={costCentreCode} onChange={e=>setCostCentreCode(e.target.value.toUpperCase())} placeholder="e.g. ADMIN"/></label>
      <label>Name<input required minLength={2} maxLength={120} value={costCentreName} onChange={e=>setCostCentreName(e.target.value)} placeholder="e.g. Administration"/></label></div>
      <div className="fa-expense-form-actions"><button type="button" onClick={()=>setShowCostCentre(false)} disabled={busy}>Cancel</button><button disabled={busy}>{busy?"Saving…":"Save cost centre"}</button></div>
    </form>}
    {showSupplier && canWrite && <form className="fa-expense-form" onSubmit={addSupplier}>
      <h3>New supplier</h3>
      <div className="fa-expense-form-grid">
        <label>Supplier name<input required minLength={2} maxLength={160} value={supplierName} onChange={e=>setSupplierName(e.target.value)} placeholder="Supplier / business name"/></label>
        <label>Contact person<input value={supplierContact} onChange={e=>setSupplierContact(e.target.value)} placeholder="Optional"/></label>
        <label>Phone<input value={supplierPhone} onChange={e=>setSupplierPhone(e.target.value)} placeholder="+265…"/></label>
        <label>Email<input type="email" value={supplierEmail} onChange={e=>setSupplierEmail(e.target.value)} placeholder="Optional"/></label>
      </div>
      <div className="fa-expense-form-actions"><button type="button" onClick={()=>setShowSupplier(false)} disabled={busy}>Cancel</button><button disabled={busy}>{busy ? "Saving…" : "Save supplier"}</button></div>
    </form>}
    {showExpense && canWrite && <form className="fa-expense-form" onSubmit={addExpense}>
      <h3>Record a school expense</h3>
      <p>New expenses enter approval first. Approval records the cost and liability; payment later clears the liability from the selected cash or bank account.</p>
      <div className="fa-expense-form-grid">
        <label>Description<input required minLength={3} maxLength={500} value={description} onChange={e=>setDescription(e.target.value)} placeholder="e.g. Electricity bill for December"/></label>
        <label>Supplier<select value={expenseSupplier} onChange={e=>setExpenseSupplier(e.target.value)}><option value="">Direct / no supplier</option>{workspace.suppliers.filter(s=>s.status==="active").map(s=><option key={s.id} value={s.id}>{s.supplier_name}</option>)}</select></label>
        <label>Cost centre<select required value={expenseCostCentre} onChange={e=>setExpenseCostCentre(e.target.value)}><option value="">Choose department / cost centre</option>{workspace.costCentres.map(c=><option key={c.id} value={c.id}>{c.cost_centre_code} · {c.cost_centre_name}</option>)}</select></label>
        <label>Expense category<select required value={expenseAccount} onChange={e=>setExpenseAccount(e.target.value)}><option value="">Choose account</option>{workspace.expenseAccounts.map(a=><option key={a.id} value={a.id}>{a.account_code} · {a.account_name}</option>)}</select></label>
        <label>Amount ({currencyCode})<input required type="number" min="0.01" step="0.01" value={amount} onChange={e=>setAmount(e.target.value)} placeholder="0.00"/></label>
        <label>Expense date<input required type="date" value={expenseDate} onChange={e=>setExpenseDate(e.target.value)}/></label>
        <label>Due date (optional)<input type="date" min={expenseDate} value={dueDate} onChange={e=>setDueDate(e.target.value)}/></label>
        <label>Reference<input value={reference} onChange={e=>setReference(e.target.value)} placeholder="Invoice / receipt reference"/></label>
        <label>Notes<input value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Additional details"/></label>
      </div>
      <div className="fa-expense-form-actions"><button type="button" onClick={()=>setShowExpense(false)} disabled={busy}>Cancel</button><button disabled={busy || !expenseAccount || !expenseCostCentre}>{busy ? "Submitting…" : "Submit for approval"}</button></div>
    </form>}
    {loading ? <p className="fa-accounting-empty">Loading expense records…</p> : <div className="fa-accounting-table-wrap"><table><thead><tr><th>EXPENSE</th><th>SUPPLIER</th><th>CATEGORY</th><th>COST CENTRE</th><th>DATE</th><th>AMOUNT</th><th>STATUS</th><th>ACTION</th></tr></thead><tbody>
      {workspace.expenses.map(expense=><tr key={expense.id}>
        <td><strong>{expense.expense_number}</strong><small className="fa-payment-note">{expense.description}</small>{expense.rejection_reason && <small className="fa-payment-note">Rejection: {expense.rejection_reason}</small>}{expense.reversal_reason && <small className="fa-payment-note">Reversal: {expense.reversal_reason}</small>}</td>
        <td>{supplierNameFor(expense.supplier_id)}</td><td>{accountNameFor(expense.expense_account_id)}</td><td>{workspace.costCentres.find(c=>c.id===expense.cost_centre_id)?.cost_centre_name ?? "Unassigned"}</td>
        <td>{new Date(expense.expense_date+"T00:00:00").toLocaleDateString("en-MW")}</td>
        <td>{money(expense.amount,expense.currency_code)}</td><td><span className={"fa-status "+(expense.status==="paid"?"open":expense.status==="rejected"||expense.status==="void"?"closed":"pending")}>{expense.status.replaceAll("_"," ")}</span></td>
        <td><div className="fa-payment-actions">
          {canWrite && expense.status==="pending_approval" && <button type="button" onClick={()=>{setReviewExpense(expense);setReviewReason("");}}>Review</button>}
          {canWrite && expense.status==="approved" && <button type="button" onClick={()=>{setPayExpense(expense);setPaymentDate(today());}}>Record payment</button>}{canWrite && (expense.status==="approved" || expense.status==="paid") && <button type="button" onClick={()=>{setReversingExpense(expense);setReversalDate(today());setReversalReason("");setConfirmCashEffect(false);}}>Reverse</button>}
        </div></td>
      </tr>)}
      {!workspace.expenses.length && <tr><td colSpan={8} className="fa-accounting-empty">No expenses have been recorded yet.</td></tr>}
    </tbody></table></div>}
    <div className="fa-supplier-register"><div><h3>Supplier directory</h3><span>{workspace.suppliers.length} supplier{workspace.suppliers.length===1?"":"s"}</span></div>
      {workspace.suppliers.map(s=><div key={s.id}><strong>{s.supplier_name}</strong><span>{[s.contact_name,s.phone].filter(Boolean).join(" · ") || "No contact details"}</span></div>)}
      {!workspace.suppliers.length && <p>No suppliers registered yet.</p>}
    </div>
    {reviewExpense && <div className="fa-expense-dialog"><h3>Review {reviewExpense.expense_number}</h3><p>{reviewExpense.description} · {money(reviewExpense.amount,reviewExpense.currency_code)}</p><label>Reason (required only when rejecting)<textarea value={reviewReason} onChange={e=>setReviewReason(e.target.value)} placeholder="Explain why this expense is being rejected, if applicable."/></label><div><button type="button" onClick={()=>setReviewExpense(null)} disabled={busy}>Cancel</button><button type="button" onClick={()=>void review("reject")} disabled={busy||reviewReason.trim().length<3}>Reject</button><button type="button" onClick={()=>void review("approve")} disabled={busy}>Approve</button></div><small>The person who recorded an expense cannot approve their own request.</small></div>}
    {reversingExpense && <div className="fa-expense-dialog" role="dialog" aria-modal="true" aria-labelledby="expense-reversal-title">
      <h3 id="expense-reversal-title">Reverse {reversingExpense.expense_number}</h3>
      <p>{reversingExpense.description} · {money(reversingExpense.amount,reversingExpense.currency_code)}</p>
      <p>This creates new opposite ledger entries in an open financial period. The original entries are preserved. {reversingExpense.status==="paid" ? "Because this expense was paid, the reversal also increases the cash/bank ledger by reversing the original payment. Only proceed if no payment was actually made or the supplier returned the funds; this does not physically transfer money." : "The expense recognition entry will be reversed; no cash or bank balance is changed."}</p>
      <div className="fa-expense-form-grid">
        <label>Reversal date<input type="date" value={reversalDate} onChange={e=>setReversalDate(e.target.value)} required/></label>
        <label>Reason<textarea value={reversalReason} onChange={e=>setReversalReason(e.target.value)} minLength={3} maxLength={400} required placeholder="Explain why this expense is being reversed."/></label>
      </div>
      {reversingExpense.status==="paid" && <label className="fa-reversal-confirm"><input type="checkbox" checked={confirmCashEffect} onChange={e=>setConfirmCashEffect(e.target.checked)}/> I confirm no payment was made for this expense, or the supplier returned the funds, so reversing the cash/bank ledger is correct.</label>}
      <div><button type="button" onClick={()=>{setReversingExpense(null);setConfirmCashEffect(false);}} disabled={busy}>Cancel</button><button type="button" onClick={()=>void reverseExpenseNow()} disabled={busy||!reversalDate||reversalReason.trim().length<3||(reversingExpense.status==="paid"&&!confirmCashEffect)}>{busy?"Reversing…":"Confirm reversal"}</button></div>
    </div>}
    {payExpense && <div className="fa-expense-dialog"><h3>Pay {payExpense.expense_number}</h3><p>{payExpense.description} · {money(payExpense.amount,payExpense.currency_code)}</p><div className="fa-expense-form-grid">
      <label>Pay from<select value={paymentAccount} onChange={e=>setPaymentAccount(e.target.value)}>{workspace.paymentAccounts.map(a=><option key={a.id} value={a.id}>{a.account_code} · {a.account_name}</option>)}</select></label>
      <label>Payment method<select value={paymentMethod} onChange={e=>{const method=e.target.value;setPaymentMethod(method);const key=method==="cash"?"cash_on_hand":method==="bank_transfer"||method==="cheque"?"bank_accounts":method==="airtel_money"||method==="mpamba"?"mobile_money_clearing":"";const match=workspace.paymentAccounts.find(a=>a.system_key===key);if(match)setPaymentAccount(match.id);}}><option value="bank_transfer">Bank transfer</option><option value="cash">Cash</option><option value="airtel_money">Airtel Money</option><option value="mpamba">Mpamba</option><option value="cheque">Cheque</option><option value="other">Other</option></select></label>
      <label>Payment date<input type="date" value={paymentDate} onChange={e=>setPaymentDate(e.target.value)}/></label>
      <label>Payment reference<input value={paymentReference} onChange={e=>setPaymentReference(e.target.value)} placeholder="Bank / mobile money reference"/></label>
    </div><div><button type="button" onClick={()=>setPayExpense(null)} disabled={busy}>Cancel</button><button type="button" onClick={()=>void pay()} disabled={busy||!paymentAccount}>{busy?"Recording…":"Confirm payment"}</button></div></div>}
  </section>;
}
