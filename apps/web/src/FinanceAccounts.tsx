import "./finance-accounts.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { AlertCircle, CheckCircle2, ReceiptText, Wallet, BookOpen, TrendingUp } from "lucide-react";
import FinanceAccounting from "./FinanceAccounting";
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
type PayChanguReview = { txRef: string; studentId: string; expectedAmount: number; receivedAmount: number | null; providerReference: string | null; reason: string | null; createdAt: string };
type PayChanguConnection = { connected: boolean; mode?: string; providerAccountName?: string | null; status?: string; reviewRequiredCount?: number; reviewRequired?: PayChanguReview[] };
type PayChanguCheckout = { txRef: string; checkoutUrl: string; amount: number; currency: string };

function money(value: number, currency: string) {
  try { return new Intl.NumberFormat("en-MW", { style: "currency", currency, maximumFractionDigits: 2 }).format(value); }
  catch { return currency + " " + value.toLocaleString("en-MW"); }
}
function nameOf(student?: StudentOption) {
  return student ? [student.first_name, student.other_names, student.last_name].filter(Boolean).join(" ") : "Student";
}

export default function FinanceAccounts({ schoolId, accessToken, canRead, canWrite, canManagePaymentProviders = false, manualOnly = false, studentScopeId, students, years, classes }: {
  schoolId: string; accessToken: string; canRead: boolean; canWrite: boolean; canManagePaymentProviders?: boolean; manualOnly?: boolean; studentScopeId?: string;
  students: StudentOption[]; years: YearOption[]; classes: ClassOption[]; enrolments: EnrolmentOption[];
}) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [activeSection, setActiveSection] = useState<"student-accounts" | "accounting" | "expenses" | "income">("student-accounts");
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
  const [notice, setNotice] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [packageName, setPackageName] = useState("");
  const [packageClass, setPackageClass] = useState("");
  const [feeItems, setFeeItems] = useState([{ categoryId: "", amount: "" }]);
  const [packageDueDate, setPackageDueDate] = useState("");
  const [packageBusy, setPackageBusy] = useState(false);
  const [showPackageSetup, setShowPackageSetup] = useState(false);
  const [payChanguConnection, setPayChanguConnection] = useState<PayChanguConnection>({ connected: false });
  const [payChanguBusy, setPayChanguBusy] = useState(false);
  const [payChanguError, setPayChanguError] = useState("");
  const [payChanguCheckout, setPayChanguCheckout] = useState<PayChanguCheckout | null>(null);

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

  const loadPayChanguConnection = useCallback(async () => {
    if (!canRead) { setPayChanguConnection({ connected: false }); return; }
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/paychangu/connection`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, cache: "no-store",
      });
      if (!response.ok) throw new Error("PayChangu connection status could not be loaded.");
      const body: unknown = await response.json();
      const data = body && typeof body === "object" && "data" in body ? (body as {data?:unknown}).data : null;
      if (!data || typeof data !== "object" || typeof (data as PayChanguConnection).connected !== "boolean") {
        throw new Error("PayChangu connection response was incomplete.");
      }
      setPayChanguConnection(data as PayChanguConnection);
    } catch (e) {
      setPayChanguError(e instanceof Error ? e.message : "PayChangu connection status could not be loaded.");
    }
  }, [schoolId, accessToken, canRead]);

  useEffect(() => { void loadPayChanguConnection(); }, [loadPayChanguConnection]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("paychangu") === "connected") {
      setNotice("This school's PayChangu account is connected.");
      void loadPayChanguConnection();
      params.delete("paychangu");
    } else if (params.get("paychangu") === "connection_error") {
      setPayChanguError("PayChangu connection was not completed. Try again, or check the school's PayChangu account.");
      params.delete("paychangu");
    }
    const cleanedQuery = params.toString();
    if (window.location.search !== (cleanedQuery ? `?${cleanedQuery}` : "")) {
      window.history.replaceState({}, "", `${window.location.pathname}${cleanedQuery ? `?${cleanedQuery}` : ""}${window.location.hash}`);
    }
    const txRef = params.get("tx_ref");
    if (params.get("payment") === "paychangu" && txRef && params.get("status") === "failed") {
      setNotice("The PayChangu payment attempt failed or was cancelled. No receipt was issued; the hosted checkout may still allow another attempt.");
      params.delete("payment"); params.delete("tx_ref"); params.delete("status");
      const query = params.toString();
      window.history.replaceState({}, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
    } else if (params.get("payment") === "paychangu" && txRef) {
      void (async () => {
        try {
          const response = await fetch(`${API_URL}/api/v1/payments/paychangu/school-fees/status/${encodeURIComponent(txRef)}`, {
            headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, cache: "no-store",
          });
          const body: unknown = await response.json().catch(() => null);
          if (response.ok) {
            const data = body && typeof body === "object" && "data" in body ? (body as {data?:unknown}).data : null;
            if (data && typeof data === "object" && (data as {status?:string}).status === "confirmed") {
              setNotice("PayChangu payment confirmed. The student's fee balance has been updated.");
              await loadAccounts();
            } else if (data && typeof data === "object" && (data as {status?:string}).status === "review_required") {
              setNotice("PayChangu confirmed a payment that needs finance review before it can be allocated to the student's balance.");
              await loadPayChanguConnection();
            } else if (data && typeof data === "object" && (data as {status?:string}).status === "failed") {
              setNotice("The PayChangu payment failed or was cancelled. No fee receipt was issued.");
            } else setNotice("PayChangu returned you to EduManager. The payment is still being verified.");
          } else setNotice("Your payment is not yet confirmed. Refresh the account shortly.");
        } catch { setNotice("Your payment is not yet confirmed. Refresh the account shortly."); }
        params.delete("payment"); params.delete("tx_ref");
        const query = params.toString();
        window.history.replaceState({}, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
      })();
    }
  }, [accessToken, loadAccounts, loadPayChanguConnection]);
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

  async function connectPayChangu() {
    if (!canManagePaymentProviders || !canWrite || payChanguBusy) return;
    setPayChanguBusy(true); setPayChanguError("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/paychangu/connect`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      });
      const body: unknown = await response.json().catch(() => null);
      const data = body && typeof body === "object" && "data" in body ? (body as {data?:unknown}).data : null;
      if (!response.ok || !data || typeof data !== "object" || typeof (data as {authorizationUrl?:unknown}).authorizationUrl !== "string") {
        const message = body && typeof body === "object" && "message" in body && typeof (body as {message?:unknown}).message === "string"
          ? (body as {message:string}).message : "PayChangu connection could not be started.";
        throw new Error(message);
      }
      window.location.assign((data as {authorizationUrl:string}).authorizationUrl);
    } catch (e) {
      setPayChanguError(e instanceof Error ? e.message : "PayChangu connection could not be started.");
      setPayChanguBusy(false);
    }
  }

  async function disconnectPayChangu() {
    if (!canWrite || payChanguBusy) return;
    setPayChanguBusy(true); setPayChanguError("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/paychangu/connection`, {
        method: "DELETE", headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      });
      if (!response.ok) throw new Error("PayChangu could not be disconnected.");
      setPayChanguConnection({ connected: false, status: "disconnected" });
      setPayChanguCheckout(null);
      setNotice("New PayChangu checkouts are disabled in EduManager. Existing payment sessions can still finish verification. To revoke access completely, remove EduManager from PayChangu's Connected Apps.");
    } catch (e) { setPayChanguError(e instanceof Error ? e.message : "PayChangu could not be disconnected."); }
    finally { setPayChanguBusy(false); }
  }

  async function checkPayChanguPaymentStatus() {
    if (!payChanguCheckout || payChanguBusy) return;
    setPayChanguBusy(true); setPayChanguError("");
    try {
      const response = await fetch(`${API_URL}/api/v1/payments/paychangu/school-fees/status/${encodeURIComponent(payChanguCheckout.txRef)}`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      const data = body && typeof body === "object" && "data" in body ? (body as {data?:unknown}).data : null;
      const status = data && typeof data === "object" ? (data as {status?:string}).status : undefined;
      if (status === "confirmed") {
        setNotice("PayChangu payment confirmed. The student's fee balance has been updated.");
        await loadAccounts();
      } else if (status === "review_required") {
        setPayChanguError("The payment needs finance review before it can be allocated to the student's balance.");
        await loadPayChanguConnection();
      } else if (status === "failed") {
        setNotice("The PayChangu payment failed or was cancelled. No fee receipt was issued.");
      } else {
        setNotice("Payment is not confirmed yet. Check again after the payer completes checkout.");
      }
    } catch {
      setNotice("Payment is not confirmed yet. Check again after the payer completes checkout.");
    } finally { setPayChanguBusy(false); }
  }

  async function createPayChanguPaymentLink() {
    if (!selectedAccount || !canWrite || !payChanguConnection.connected || payChanguBusy) return;
    const numericAmount = Number(amount);
    if (!Number.isSafeInteger(numericAmount) || numericAmount <= 0 || numericAmount > 2147483647
      || numericAmount > selectedAccount.outstanding_balance) {
      setPayChanguError("Enter a valid amount within the student's outstanding balance."); return;
    }
    setPayChanguBusy(true); setPayChanguError(""); setPayChanguCheckout(null);
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/paychangu/checkout`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ studentId: selectedAccount.student_id, academicYearId: selectedAccount.academic_year_id,
          amount: numericAmount, payerName: payer.trim() }),
      });
      const body: unknown = await response.json().catch(() => null);
      const data = body && typeof body === "object" && "data" in body ? (body as {data?:unknown}).data : null;
      if (!response.ok || !data || typeof data !== "object" || typeof (data as {checkoutUrl?:unknown}).checkoutUrl !== "string"
        || typeof (data as {txRef?:unknown}).txRef !== "string") {
        const message = body && typeof body === "object" && "message" in body && typeof (body as {message?:unknown}).message === "string"
          ? (body as {message:string}).message : "PayChangu payment link could not be created.";
        throw new Error(message);
      }
      setPayChanguCheckout(data as PayChanguCheckout);
      setNotice("PayChangu payment link created. Share it with the payer; the student balance updates after provider verification.");
    } catch (e) { setPayChanguError(e instanceof Error ? e.message : "PayChangu payment link could not be created."); }
    finally { setPayChanguBusy(false); }
  }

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

  if (activeSection === "accounting" && canRead && !manualOnly) return <section className="finance-accounts space-y-6">
    <div className="fa-section-switch"><button type="button" onClick={() => setActiveSection("student-accounts")}><Wallet size={15}/> Student accounts</button><button type="button" onClick={() => setActiveSection("expenses")}><ReceiptText size={15}/> Expenses</button><span><BookOpen size={15}/> Accounting</span></div>
    <FinanceAccounting schoolId={schoolId} accessToken={accessToken} canRead={canRead} canWrite={canWrite} currencyCode={accounts[0]?.currency_code ?? "MWK"}/>
  </section>;
  if (activeSection === "expenses" && canRead && !manualOnly) return <section className="finance-accounts space-y-6">
    <div className="fa-section-switch"><button type="button" onClick={() => setActiveSection("student-accounts")}><Wallet size={15}/> Student accounts</button><span><ReceiptText size={15}/> Expenses</span><button type="button" onClick={() => setActiveSection("accounting")}><BookOpen size={15}/> Accounting</button></div>
    <FinanceExpenses schoolId={schoolId} accessToken={accessToken} canRead={canRead} canWrite={canWrite} currencyCode={accounts[0]?.currency_code ?? "MWK"}/>
  </section>;
  if (activeSection === "income" && canRead && !manualOnly) return <section className="finance-accounts space-y-6">
    <div className="fa-section-switch"><button type="button" onClick={() => setActiveSection("student-accounts")}><Wallet size={15}/> Student accounts</button><button type="button" onClick={() => setActiveSection("expenses")}><ReceiptText size={15}/> Expenses</button><span><TrendingUp size={15}/> Income</span><button type="button" onClick={() => setActiveSection("accounting")}><BookOpen size={15}/> Accounting</button></div>
    <FinanceIncome schoolId={schoolId} accessToken={accessToken} canRead={canRead} canWrite={canWrite} currencyCode={accounts[0]?.currency_code ?? "MWK"}/>
  </section>;

  return <section className="finance-accounts space-y-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-xl font-semibold">Student fee balances</h2><p className="mt-1 text-sm text-slate-500">Class fee structures create balances directly. Record payments and issue receipts.</p></div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600"><Wallet className="mr-2 inline h-4 w-4" /> Account-based fee ledger</div>
        {canRead && !manualOnly && <><button type="button" onClick={() => setActiveSection("accounting")}><BookOpen className="mr-2 inline h-4 w-4"/> Accounting</button><button type="button" onClick={() => setActiveSection("expenses")}><ReceiptText className="mr-2 inline h-4 w-4"/> Expenses</button><button type="button" onClick={() => setActiveSection("income")}><TrendingUp className="mr-2 inline h-4 w-4"/> Income</button></>}
      </div>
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
    {canRead && <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h3 className="font-semibold text-slate-800">PayChangu online collections</h3>
          <p className="mt-1 text-sm text-slate-500">Connect this school's own PayChangu merchant account. Customer payments go directly to the school.</p>
          {payChanguConnection.connected
            ? <p className="mt-2 text-sm text-emerald-700">Connected{payChanguConnection.providerAccountName ? ` · ${payChanguConnection.providerAccountName}` : ""} · {payChanguConnection.mode === "live" ? "Live" : "Test"} mode</p>
            : <p className="mt-2 text-sm text-slate-500">{payChanguConnection.status === "disconnected" ? "PayChangu is disabled in EduManager. Reconnect to accept new payments." : "No PayChangu account connected."}</p>}
        </div>
        {canManagePaymentProviders && canWrite && (payChanguConnection.connected
          ? <button type="button" onClick={disconnectPayChangu} disabled={payChanguBusy} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50">{payChanguBusy ? "Please wait…" : "Disable PayChangu"}</button>
          : <button type="button" onClick={connectPayChangu} disabled={payChanguBusy} className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">{payChanguBusy ? "Connecting…" : payChanguConnection.status === "disconnected" ? "Reconnect PayChangu" : "Connect PayChangu"}</button>)}
      </div>
      {typeof payChanguConnection.reviewRequiredCount === "number" && payChanguConnection.reviewRequiredCount > 0
        && <p role="alert" className="mt-3 text-sm text-amber-800">{payChanguConnection.reviewRequiredCount} PayChangu payment(s) need finance review because the provider amount or student balance did not match the checkout.</p>}
      {payChanguConnection.reviewRequired && payChanguConnection.reviewRequired.length > 0 && <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
        <p className="text-sm font-semibold text-amber-900">Payments requiring manual review</p>
        <p className="mt-1 text-xs text-amber-800">Check the school's PayChangu dashboard before recording a separate receipt or arranging a refund.</p>
        <div className="mt-2 space-y-2">
          {payChanguConnection.reviewRequired.map(item => <div key={item.txRef} className="rounded-md border border-amber-200 bg-white p-2 text-sm">
            <div className="flex flex-wrap justify-between gap-2"><span className="font-medium text-slate-800">{money(item.expectedAmount,"MWK")} expected</span>
              <span className="text-slate-600">Received: {item.receivedAmount === null ? "Not available" : money(item.receivedAmount,"MWK")}</span></div>
            <p className="mt-1 break-all text-xs text-slate-500">Student: {item.studentId} · Reference: {item.providerReference || item.txRef}</p>
            {item.reason && <p className="mt-1 text-xs text-amber-800">{item.reason}</p>}
          </div>)}
        </div>
        {typeof payChanguConnection.reviewRequiredCount === "number" && payChanguConnection.reviewRequiredCount > payChanguConnection.reviewRequired.length
          && <p className="mt-2 text-xs text-amber-800">Showing the 10 most recent of {payChanguConnection.reviewRequiredCount} items.</p>}
      </div>}
      {payChanguError && <p role="alert" className="mt-3 text-sm text-rose-700">{payChanguError}</p>}
      {payChanguCheckout && <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
        <p className="text-sm font-semibold text-slate-800">Payment link ready · {money(payChanguCheckout.amount,payChanguCheckout.currency)}</p>
        <p className="mt-1 break-all text-xs text-slate-500">{payChanguCheckout.txRef}</p>
        <a href={payChanguCheckout.checkoutUrl} target="_blank" rel="noreferrer" className="mt-2 inline-flex rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white">Open PayChangu checkout</a>
        <button type="button" onClick={() => { void navigator.clipboard?.writeText(payChanguCheckout.checkoutUrl); setNotice("Payment link copied."); }} className="ml-2 mt-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium">Copy link</button>
        <button type="button" onClick={checkPayChanguPaymentStatus} disabled={payChanguBusy} className="ml-2 mt-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50">{payChanguBusy ? "Checking…" : "Check payment status"}</button>
      </div>}
    </div>}
    {canWrite && <div className="rounded-xl border border-slate-200 bg-white p-4">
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
      <p className="mb-4 text-sm text-slate-500">{nameOf(students.find(s=>s.id===selectedAccount.student_id))} · Outstanding {money(selectedAccount.outstanding_balance,selectedAccount.currency_code)}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-medium">Amount<input required min="0.01" step="0.01" type="number" value={amount} onChange={e=>setAmount(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"/></label>
        <label className="text-sm font-medium">Payment method<select value={method} onChange={e=>setMethod(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"><option value="cash">Cash</option><option value="airtel_money">Airtel Money</option><option value="mpamba">Mpamba</option><option value="bank_transfer">Bank transfer</option><option value="cheque">Cheque</option><option value="other">Other</option></select></label>
        <label className="text-sm font-medium">Payer name<input value={payer} onChange={e=>setPayer(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"/></label>
        <label className="text-sm font-medium">Transaction reference<input value={reference} onChange={e=>setReference(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"/></label>
      </div>
      <label className="mt-3 block text-sm font-medium">Notes<textarea value={notes} onChange={e=>setNotes(e.target.value)} rows={2} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"/></label>
      <button disabled={busy || !amount || Number(amount)>selectedAccount.outstanding_balance} className="mt-4 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{busy ? "Recording…" : "Record payment and issue receipt"}</button>
      {payChanguConnection.connected && <button type="button" onClick={createPayChanguPaymentLink} disabled={payChanguBusy || !amount || Number(amount)>selectedAccount.outstanding_balance} className="ml-2 mt-4 rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-800 disabled:opacity-50">{payChanguBusy ? "Creating link…" : "Generate PayChangu payment link"}</button>}
    </form>}
    {receipt && <div className="rounded-xl border border-emerald-200 bg-white p-5"><div className="flex items-center gap-2 font-semibold text-emerald-700"><CheckCircle2 className="h-5 w-5"/>Payment receipt issued</div><div className="mt-3 grid gap-2 text-sm sm:grid-cols-3"><div><div className="text-slate-500">Receipt number</div><div className="font-semibold">{receipt.receipt_number}</div></div><div><div className="text-slate-500">Amount received</div><div className="font-semibold">{money(receipt.amount,receipt.currency_code)}</div></div><div><div className="text-slate-500">Remaining balance</div><div className="font-semibold">{money(receipt.outstanding_balance,receipt.currency_code)}</div></div></div></div>}
    <FinancePaymentRegister schoolId={schoolId} accessToken={accessToken} canRead={canRead} canWrite={canWrite} manualOnly={manualOnly} studentId={selectedStudent || studentScopeId}/>
  </section>;
}
