import "./finance-accounts.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { AlertCircle, CheckCircle2, ReceiptText, Wallet, BookOpen, TrendingUp } from "lucide-react";
import FinanceAccounting from "./FinanceAccounting";
import FinancePayChangu from "./FinancePayChangu";
import FinancePaymentRegister from "./FinancePaymentRegister";
import FinanceExpenses from "./FinanceExpenses";
import FinanceIncome from "./FinanceIncome";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");

type StudentOption = { id: string; student_id_number: string; first_name: string; last_name: string; other_names?: string | null };
type YearOption = { id: string; name: string; status: string };
type ClassOption = { id: string; name: string; academic_year_id?: string };
type EnrolmentOption = { id: string; student_id: string; class_id: string; academic_year_id: string; status: string };
type Account = { school_id: string; student_id: string; academic_year_id: string; currency_code: string; due_date: string | null; charged_total: number; paid_total: number; outstanding_balance: number };
type Receipt = { payment_id: string; receipt_number: string; amount: number; currency_code: string; outstanding_balance: number };
type Category = { id: string; code: string; name: string; is_active: boolean };

function money(value: number, currency: string) {
  try { return new Intl.NumberFormat("en-MW", { style: "currency", currency, maximumFractionDigits: 2 }).format(value); }
  catch { return currency + " " + value.toLocaleString("en-MW"); }
}
function nameOf(student?: StudentOption) {
  return student ? [student.first_name, student.other_names, student.last_name].filter(Boolean).join(" ") : "Student";
}

export default function FinanceAccounts({ schoolId, accessToken, canRead, canWrite, manualOnly = false, studentScopeId, students, years, classes, onOpenStudent }: {
  schoolId: string; accessToken: string; canRead: boolean; canWrite: boolean; manualOnly?: boolean; studentScopeId?: string;
  students: StudentOption[]; years: YearOption[]; classes: ClassOption[]; enrolments: EnrolmentOption[]; onOpenStudent?: (studentId: string) => void;
}) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [activeSection, setActiveSection] = useState<"student-accounts" | "collections" | "accounting" | "expenses" | "income">("student-accounts");
  const activeScope = useRef({ schoolId, accessToken, canRead });
  activeScope.current = { schoolId, accessToken, canRead };
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedStudent, setSelectedStudent] = useState(studentScopeId ?? "");
  const [selectedYear, setSelectedYear] = useState(years.find(y => y.status === "active")?.id ?? years[0]?.id ?? "");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("cash");
  const [payer, setPayer] = useState("");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [feeCheckoutBusy, setFeeCheckoutBusy] = useState(false);
  const [feeCheckoutUrl, setFeeCheckoutUrl] = useState("");
  const [notice, setNotice] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [packageName, setPackageName] = useState("");
  const [packageClass, setPackageClass] = useState("");
  const [feeItems, setFeeItems] = useState([{ categoryId: "", amount: "" }]);
  const [packageDueDate, setPackageDueDate] = useState("");
  const [packageBusy, setPackageBusy] = useState(false);
  const [showPackageSetup, setShowPackageSetup] = useState(false);

  const loadAccounts = useCallback(async () => {
    const requestSchoolId = schoolId;
    const requestAccessToken = accessToken;
    const requestCanRead = canRead;
    const isCurrent = () => activeScope.current.schoolId === requestSchoolId
      && activeScope.current.accessToken === requestAccessToken
      && activeScope.current.canRead === requestCanRead;
    if (!canRead) { setAccounts([]); setLoading(false); setError(""); return; }
    setLoading(true); setError("");
    try {
      const all: Account[] = [];
      let complete = false;
      for (let offset = 0; offset < 10000; offset += 100) {
        const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(requestSchoolId)}/finance/accounts?limit=100&offset=${offset}`, {
          headers: { Authorization: `Bearer ${requestAccessToken}`, Accept: "application/json" }, cache: "no-store",
        });
        if (!response.ok) throw new Error(response.status === 403 ? "You do not have permission to view fee balances." : "Student fee balances could not be loaded.");
        const body: unknown = await response.json();
        if (!body || typeof body !== "object" || !Array.isArray((body as { data?: unknown }).data)) throw new Error("The fee balance response was incomplete.");
        const rows = (body as { data: unknown[] }).data;
        const valid = rows.filter((row): row is Account => !!row && typeof row === "object"
          && typeof (row as Account).school_id === "string" && (row as Account).school_id === requestSchoolId
          && typeof (row as Account).student_id === "string" && typeof (row as Account).academic_year_id === "string"
          && typeof (row as Account).currency_code === "string" && typeof (row as Account).charged_total === "number"
          && typeof (row as Account).paid_total === "number" && typeof (row as Account).outstanding_balance === "number"
          && ((row as Account).due_date === null || typeof (row as Account).due_date === "string"));
        if (valid.length !== rows.length) throw new Error("EduManager received an invalid or incorrectly scoped fee balance record.");
        all.push(...valid);
        if (rows.length < 100) { complete = true; break; }
      }
      if (!complete) throw new Error("This school has more than 10,000 student fee accounts. Narrow the report before continuing.");
      if (isCurrent()) setAccounts(all);
    } catch (e) {
      if (isCurrent()) setError(e instanceof Error ? e.message : "Student fee balances could not be loaded.");
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [schoolId, accessToken, canRead]);

  useEffect(() => { void loadAccounts(); }, [loadAccounts]);
  useEffect(() => {
    setAccounts([]);
    setCategories([]);
    setError("");
    setNotice("");
    setReceipt(null);
    setLoading(canRead);
    setSelectedStudent(studentScopeId ?? "");
    setSelectedYear(years.find(y => y.status === "active")?.id ?? years[0]?.id ?? "");
  }, [schoolId, accessToken, canRead, studentScopeId]);

  useEffect(() => {
    const requestSchoolId = schoolId;
    const requestAccessToken = accessToken;
    const requestCanRead = canRead;
    const isCurrent = () => activeScope.current.schoolId === requestSchoolId
      && activeScope.current.accessToken === requestAccessToken
      && activeScope.current.canRead === requestCanRead;
    if (!canRead) { setCategories([]); return; }
    void fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(requestSchoolId)}/finance/catalog`, {
      headers: { Authorization: `Bearer ${requestAccessToken}`, Accept: "application/json" }, cache: "no-store",
    }).then(async response => {
      if (!response.ok) throw new Error("Fee categories could not be loaded.");
      const body: unknown = await response.json();
      const data = body && typeof body === "object" && "data" in body ? (body as {data?:{categories?:unknown}}).data : null;
      if (!data || !Array.isArray(data.categories)) throw new Error("Fee category response was incomplete.");
      const nextCategories = data.categories.filter((item): item is Category => !!item && typeof item === "object"
        && typeof (item as Category).id === "string" && typeof (item as Category).name === "string"
        && typeof (item as Category).is_active === "boolean" && (item as Category).is_active);
      if (isCurrent()) setCategories(nextCategories);
    }).catch(e => { if (isCurrent()) setError(e instanceof Error ? e.message : "Fee categories could not be loaded."); });
  }, [schoolId, accessToken, canRead]);

  useEffect(() => { if (studentScopeId) setSelectedStudent(studentScopeId); }, [studentScopeId]);

  const visibleAccounts = useMemo(() => accounts.filter(a => (!selectedYear || a.academic_year_id === selectedYear)
    && (!studentScopeId || a.student_id === studentScopeId)
    && (!selectedStudent || a.student_id === selectedStudent)), [accounts, selectedYear, selectedStudent, studentScopeId]);
  const selectedAccount = visibleAccounts.find(a => a.student_id === selectedStudent)
    ?? accounts.find(a => a.student_id === selectedStudent && a.academic_year_id === selectedYear);

  const feeSummary = useMemo(() => {
    const totals = new Map<string, { collected: number; outstanding: number }>();
    for (const account of visibleAccounts) {
      const current = totals.get(account.currency_code) ?? { collected: 0, outstanding: 0 };
      current.collected += account.paid_total;
      current.outstanding += account.outstanding_balance;
      totals.set(account.currency_code, current);
    }
    return Array.from(totals.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [visibleAccounts]);
  const summaryValue = (key: "collected" | "outstanding") => feeSummary.length
    ? feeSummary.map(([currency, totals]) => money(totals[key], currency)).join(" · ")
    : money(0, accounts[0]?.currency_code ?? "MWK");

  async function recordPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedAccount || !canWrite || busy) return;
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0 || Math.round(numericAmount * 100) !== numericAmount * 100) {
      setError("Enter a valid amount with no more than two decimal places."); return;
    }
    setBusy(true); setError(""); setNotice(""); setReceipt(null);
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/account-payments`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ studentId: selectedAccount.student_id, academicYearId: selectedAccount.academic_year_id,
          amount: numericAmount, paymentMethod: method, payerName: payer.trim(), reference: reference.trim(), notes: notes.trim(), paidAt: new Date().toISOString() }),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message = body && typeof body === "object" && "message" in body && typeof (body as {message?:unknown}).message === "string"
          ? (body as {message:string}).message : "The payment could not be recorded.";
        throw new Error(message);
      }
      const data = body && typeof body === "object" && "data" in body ? (body as {data: Receipt}).data : null;
      if (!data || typeof data.receipt_number !== "string") throw new Error("Payment was recorded but the receipt response was incomplete. Refresh the account before retrying.");
      setReceipt(data); setNotice("Payment recorded successfully."); setAmount(""); setPayer(""); setReference(""); setNotes("");
      await loadAccounts();
    } catch (e) { setError(e instanceof Error ? e.message : "The payment could not be recorded."); }
    finally { setBusy(false); }
  }

  async function createOnlineFeeCheckout() {
    if (!selectedAccount || !canWrite || feeCheckoutBusy) return;
    const numericAmount = Number(amount);
    if (!Number.isSafeInteger(numericAmount) || numericAmount <= 0 || numericAmount > selectedAccount.outstanding_balance) {
      setError("Online fee checkout requires a whole MWK amount within the outstanding balance."); return;
    }
    setFeeCheckoutBusy(true); setError(""); setNotice(""); setFeeCheckoutUrl("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/paychangu/fee-checkout`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ studentId: selectedAccount.student_id, academicYearId: selectedAccount.academic_year_id,
          amount: numericAmount, requestId: crypto.randomUUID() }),
      });
      const body: unknown = await response.json().catch(() => null);
      const data = body && typeof body === "object" && "data" in body ? (body as {data?:unknown}).data : null;
      if (!response.ok || !data || typeof data !== "object" || !("checkoutUrl" in data) || typeof (data as {checkoutUrl?:unknown}).checkoutUrl !== "string") {
        const message = body && typeof body === "object" && "message" in body && typeof (body as {message?:unknown}).message === "string"
          ? (body as {message:string}).message : "Online fee checkout could not be created.";
        throw new Error(message);
      }
      setFeeCheckoutUrl((data as {checkoutUrl:string}).checkoutUrl);
      setNotice("Secure PayChangu payment link created. Share it with the parent or payer.");
    } catch (e) { setError(e instanceof Error ? e.message : "Online fee checkout could not be created."); setFeeCheckoutBusy(false); }
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const txRef = params.get("feePayment");
    if (!txRef || !/^fee_[A-Za-z0-9_-]{12,100}$/.test(txRef)) return;
    const providerStatus = (params.get("status") || "").toLowerCase();
    params.delete("feePayment");
    params.delete("tx_ref");
    params.delete("status");
    const query = params.toString();
    window.history.replaceState({}, "", window.location.pathname + (query ? `?${query}` : "") + window.location.hash);
    if (["failed","cancelled","canceled"].includes(providerStatus)) {
      setError("The PayChangu payment was cancelled or failed. No fee receipt was recorded.");
      return;
    }
    let cancelled = false;
    void (async () => {
      for (let attempt = 0; attempt < 6 && !cancelled; attempt++) {
        try {
          const response = await fetch(`${API_URL}/api/v1/payments/paychangu/fee/status/${encodeURIComponent(txRef)}`, { headers: { Accept: "application/json" }, cache: "no-store" });
          const body: unknown = await response.json().catch(() => null);
          const data = body && typeof body === "object" && "data" in body ? (body as {data?:unknown}).data : null;
          if (response.ok && data && typeof data === "object" && "status" in data && (data as {status?:unknown}).status === "confirmed") {
            if (!cancelled) { setNotice("Online fee payment confirmed. The student's balance has been updated and a receipt has been issued."); await loadAccounts(); }
            return;
          }
        } catch { /* Retry verification; the provider redirect is not proof of payment. */ }
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
      if (!cancelled) setNotice("Payment is still being verified. Refresh the student account shortly; do not pay again while the transaction is pending.");
    })();
    return () => { cancelled = true; };
  }, [schoolId, loadAccounts]);

  async function createPackage(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || packageBusy || !selectedYear || !packageClass) return;
    if (feeItems.some(item => !item.categoryId || !Number.isFinite(Number(item.amount)) || Number(item.amount) <= 0)) {
      setError("Choose a category and valid amount for each fee."); return;
    }
    setPackageBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/packages`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ name: packageName.trim(), academicYearId: selectedYear, classId: packageClass || null,
          dueDate: packageDueDate || null, items: feeItems.map(item => ({ categoryId: item.categoryId, name: categories.find(c => c.id === item.categoryId)?.name ?? "", amount: Number(item.amount), isMandatory: true })) }),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message = body && typeof body === "object" && "message" in body && typeof (body as {message?:unknown}).message === "string"
          ? (body as {message:string}).message : "The fee structure could not be created.";
        throw new Error(message);
      }
      setNotice("Class fee package created. Student balances have been assigned without generating invoices.");
      setPackageName(""); setFeeItems([{ categoryId: "", amount: "" }]); setPackageDueDate(""); setPackageClass("");
      setShowPackageSetup(false); await loadAccounts();
    } catch (e) { setError(e instanceof Error ? e.message : "The fee structure could not be created."); }
    finally { setPackageBusy(false); }
  }

  const yearOptions = years;
  const accountStudentIds = new Set(accounts.filter(a => !selectedYear || a.academic_year_id === selectedYear).map(a => a.student_id));
  const availableStudents = students.filter(s => accountStudentIds.has(s.id) && (!studentScopeId || s.id === studentScopeId));

  const sectionNavigation = canRead && !studentScopeId ? <nav className="fa-section-switch" aria-label="Finance sections">
    <button type="button" aria-current={activeSection === "student-accounts" ? "page" : undefined} onClick={() => setActiveSection("student-accounts")}><Wallet size={15}/> Fee accounts</button>
    <button type="button" aria-current={activeSection === "collections" ? "page" : undefined} onClick={() => setActiveSection("collections")}><ReceiptText size={15}/> Collections</button>
    <button type="button" aria-current={activeSection === "expenses" ? "page" : undefined} onClick={() => setActiveSection("expenses")}><ReceiptText size={15}/> Expenses</button>
    <button type="button" aria-current={activeSection === "income" ? "page" : undefined} onClick={() => setActiveSection("income")}><TrendingUp size={15}/> Other income</button>
    <button type="button" aria-current={activeSection === "accounting" ? "page" : undefined} onClick={() => setActiveSection("accounting")}><BookOpen size={15}/> Accounting</button>
  </nav> : null;

  if (activeSection === "accounting" && canRead) return <section className="finance-accounts space-y-6">
    {sectionNavigation}
    <FinanceAccounting schoolId={schoolId} accessToken={accessToken} canRead={canRead} canWrite={canWrite} currencyCode={accounts[0]?.currency_code ?? "MWK"}/>
  </section>;
  if (activeSection === "expenses" && canRead) return <section className="finance-accounts space-y-6">
    {sectionNavigation}
    <FinanceExpenses schoolId={schoolId} accessToken={accessToken} canRead={canRead} canWrite={canWrite} currencyCode={accounts[0]?.currency_code ?? "MWK"}/>
  </section>;
  if (activeSection === "income" && canRead) return <section className="finance-accounts space-y-6">
    {sectionNavigation}
    <FinanceIncome schoolId={schoolId} accessToken={accessToken} canRead={canRead} canWrite={canWrite} currencyCode={accounts[0]?.currency_code ?? "MWK"}/>
  </section>;
  if (activeSection === "collections" && canRead) return <section className="finance-accounts space-y-6">
    {sectionNavigation}
    <div className="fa-collections-heading"><div><h2>Payment collections</h2><p>Manage online collection and review recorded student payments.</p></div></div>
    {canWrite && <FinancePayChangu schoolId={schoolId} accessToken={accessToken} canManage={canWrite}/>}

  </section>;

  return <section className="finance-accounts space-y-6">
    {sectionNavigation}
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-xl font-semibold">{studentScopeId ? "Student fee account" : "Student fee balances"}</h2><p className="mt-1 text-sm text-slate-500">{studentScopeId ? "Review this student’s fee balance and payment history." : "Set class charges, review balances and record payments against a student’s account."}</p></div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600"><Wallet className="mr-2 inline h-4 w-4" /> Account-based fee ledger</div>
      </div>
    </div>
    <div className="fa-finance-overview" aria-label="Fee collection summary">
      <article><span>Total fees collected</span><strong>{loading ? "Loading…" : summaryValue("collected")}</strong></article>
      <article><span>Outstanding fee balance</span><strong>{loading ? "Loading…" : summaryValue("outstanding")}</strong></article>
      <p className="fa-finance-overview-note">Totals reflect the selected academic year and student filter.</p>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm font-medium text-slate-700">Academic year
        <select className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2" value={selectedYear} onChange={e=>setSelectedYear(e.target.value)}>
          {yearOptions.map(y=><option key={y.id} value={y.id}>{y.name}</option>)}
        </select>
      </label>
      <label className="text-sm font-medium text-slate-700">Student
        <select className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2" value={selectedStudent} onChange={e=>setSelectedStudent(e.target.value)} disabled={!!studentScopeId}>
          <option value="">All students</option>
          {availableStudents.map(s=><option key={s.id} value={s.id}>{nameOf(s)} · {s.student_id_number}</option>)}
        </select>
      </label>
    </div>
    {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"><AlertCircle className="mr-2 inline h-4 w-4"/>{error}</div>}
    {notice && <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700"><CheckCircle2 className="mr-2 inline h-4 w-4"/>{notice}</div>}
    {canWrite && !studentScopeId && <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h3 className="font-semibold text-slate-800">Class fee setup</h3><p className="text-sm text-slate-500">Assign fee components to active students in a class.</p></div>
        <button type="button" onClick={()=>setShowPackageSetup(v=>!v)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium">{showPackageSetup ? "Close setup" : "Create fee structure"}</button>
      </div>
      {showPackageSetup && <form onSubmit={createPackage} className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-medium">Fee structure name<input required minLength={2} value={packageName} onChange={e=>setPackageName(e.target.value)} placeholder="e.g. Term 1 Tuition" className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"/></label>
        
        <label className="text-sm font-medium">Class<select required value={packageClass} onChange={e=>setPackageClass(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"><option value="">Choose class</option>{classes.filter(cl=>!cl.academic_year_id || cl.academic_year_id===selectedYear).map(cl=><option key={cl.id} value={cl.id}>{cl.name}</option>)}</select></label>
        <div className="fee-items">
        {feeItems.map((item, index) => <div key={index} className="fee-item">
          <label>Fee category<select required value={item.categoryId} onChange={e=>setFeeItems(items=>items.map((v,i)=>i===index?{...v,categoryId:e.target.value}:v))}><option value="">Choose category</option>{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label>Amount<input required min="0.01" step="0.01" type="number" value={item.amount} onChange={e=>setFeeItems(items=>items.map((v,i)=>i===index?{...v,amount:e.target.value}:v))}/></label>
          {feeItems.length > 1 && <button type="button" onClick={()=>setFeeItems(items=>items.filter((_,i)=>i!==index))}>Remove</button>}
        </div>)}
        <button type="button" onClick={()=>setFeeItems(items=>[...items,{categoryId:"",amount:""}])} disabled={feeItems.length>=50}>+ Add fee item</button>
      </div>
        <label className="text-sm font-medium">Due date (optional)<input type="date" value={packageDueDate} onChange={e=>setPackageDueDate(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"/></label>
        <div className="flex items-end"><button disabled={packageBusy || !categories.length} className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{packageBusy ? "Assigning balances…" : "Create structure and assign balances"}</button></div>
      </form>}
    </div>}
    {loading ? <div className="rounded-xl border border-slate-200 p-8 text-center text-sm text-slate-500">Loading student balances…</div>
      : visibleAccounts.length ? <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="min-w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">Student</th><th className="px-4 py-3">Charged</th><th className="px-4 py-3">Paid</th><th className="px-4 py-3">Balance</th><th className="px-4 py-3"></th></tr></thead>
        <tbody>{visibleAccounts.map(a=>{const student=students.find(s=>s.id===a.student_id);return <tr key={a.student_id+a.academic_year_id} className="border-t border-slate-100">
          <td className="px-4 py-3"><div className="font-medium text-slate-800">{nameOf(student)}</div><div className="text-xs text-slate-500">{student?.student_id_number ?? "Student record"}</div></td>
          <td className="px-4 py-3 tabular-nums">{money(a.charged_total,a.currency_code)}</td><td className="px-4 py-3 tabular-nums">{money(a.paid_total,a.currency_code)}</td>
          <td className="px-4 py-3 font-semibold tabular-nums">{money(a.outstanding_balance,a.currency_code)}</td>
          <td className="px-4 py-3 text-right"><button type="button" className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-50" onClick={()=>setSelectedStudent(a.student_id)}>View account</button></td>
        </tr>})}</tbody>
      </table></div>
      : <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">No fee balances have been assigned for this academic year yet. Create a fee structure to assign charges to enrolled students.</div>}
    {selectedAccount && canWrite && <form onSubmit={recordPayment} className="rounded-xl border border-slate-200 bg-white p-5">
      <div className="mb-4 flex items-center gap-2"><ReceiptText className="h-5 w-5 text-slate-600"/><h3 className="font-semibold text-slate-800">Record a payment</h3></div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><p className="text-sm text-slate-500">{nameOf(students.find(s=>s.id===selectedAccount.student_id))} · Outstanding {money(selectedAccount.outstanding_balance,selectedAccount.currency_code)}</p>{onOpenStudent && <button type="button" className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-50" onClick={() => onOpenStudent(selectedAccount.student_id)}>Open student profile</button>}</div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-medium">Amount<input required min="0.01" step="0.01" type="number" value={amount} onChange={e=>setAmount(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"/></label>
        <label className="text-sm font-medium">Payment method<select value={method} onChange={e=>setMethod(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"><option value="cash">Cash</option><option value="airtel_money">Airtel Money</option><option value="mpamba">Mpamba</option><option value="bank_transfer">Bank transfer</option><option value="cheque">Cheque</option><option value="other">Other</option></select></label>
        <label className="text-sm font-medium">Payer name<input value={payer} onChange={e=>setPayer(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"/></label>
        <label className="text-sm font-medium">Transaction reference<input value={reference} onChange={e=>setReference(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"/></label>
      </div>
      <label className="mt-3 block text-sm font-medium">Notes<textarea value={notes} onChange={e=>setNotes(e.target.value)} rows={2} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"/></label>
      <div className="mt-4 flex flex-wrap gap-2">
        <button disabled={busy || !amount || Number(amount)>selectedAccount.outstanding_balance} className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{busy ? "Recording…" : "Record payment and issue receipt"}</button>
        <button type="button" onClick={()=>void createOnlineFeeCheckout()} disabled={busy || feeCheckoutBusy || !amount || !Number.isSafeInteger(Number(amount)) || Number(amount)>selectedAccount.outstanding_balance} className="rounded-lg border border-blue-700 px-4 py-2.5 text-sm font-semibold text-blue-800 disabled:opacity-50">{feeCheckoutBusy ? "Preparing checkout…" : "Create PayChangu payment link"}</button>
      </div>
      {feeCheckoutUrl && <div className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm"><p className="font-semibold text-blue-900">Payment link ready</p><p className="mt-1 break-all text-xs text-blue-800">{feeCheckoutUrl}</p><div className="mt-2 flex gap-2"><button type="button" onClick={()=>void navigator.clipboard.writeText(feeCheckoutUrl)} className="rounded-md border border-blue-300 px-3 py-1.5 text-xs font-semibold text-blue-900">Copy link</button><a href={feeCheckoutUrl} target="_blank" rel="noreferrer" className="rounded-md bg-blue-800 px-3 py-1.5 text-xs font-semibold text-white">Open checkout</a></div></div>}
      <p className="mt-2 text-xs text-slate-500">Online payments are processed through this school’s connected PayChangu account. A receipt is recorded only after server-side verification.</p>
    </form>}
    {receipt && <div className="rounded-xl border border-emerald-200 bg-white p-5"><div className="flex items-center gap-2 font-semibold text-emerald-700"><CheckCircle2 className="h-5 w-5"/>Payment receipt issued</div><div className="mt-3 grid gap-2 text-sm sm:grid-cols-3"><div><div className="text-slate-500">Receipt number</div><div className="font-semibold">{receipt.receipt_number}</div></div><div><div className="text-slate-500">Amount received</div><div className="font-semibold">{money(receipt.amount,receipt.currency_code)}</div></div><div><div className="text-slate-500">Remaining balance</div><div className="font-semibold">{money(receipt.outstanding_balance,receipt.currency_code)}</div></div></div></div>}
    <FinancePaymentRegister schoolId={schoolId} accessToken={accessToken} canRead={canRead} canWrite={canWrite} manualOnly={manualOnly} studentId={selectedStudent || studentScopeId}/>
  </section>;
}
