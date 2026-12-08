import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { AlertCircle, CheckCircle2, CircleDollarSign, FilePlus2, RefreshCw, ReceiptText, Wallet } from "lucide-react";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");

type StudentOption = { id: string; student_id_number: string; first_name: string; last_name: string; other_names?: string | null };
type YearOption = { id: string; name: string; status: string };
type Invoice = {
  invoice_id: string; invoice_number: string; student_id: string; issue_date: string; due_date: string | null;
  currency_code: string; invoice_total: number; paid_total: number; outstanding_balance: number;
};
type DraftInvoice = { invoice_id: string; invoice_number: string; status: string; currency_code: string; studentName: string; amount: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function formatMoney(amount: number, currency: string) {
  try { return new Intl.NumberFormat("en-MW", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount); }
  catch { return `${currency} ${amount.toLocaleString("en-MW")}`; }
}
function studentName(student?: StudentOption) {
  return student ? [student.first_name, student.other_names, student.last_name].filter(Boolean).join(" ") : "Student record";
}

export default function Finance({ schoolId, accessToken, canRead, canWrite, students, years }: {
  schoolId: string; accessToken: string; canRead: boolean; canWrite: boolean;
  students: StudentOption[]; years: YearOption[];
}) {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [draft, setDraft] = useState<DraftInvoice | null>(null);
  const [paymentInvoice, setPaymentInvoice] = useState<Invoice | null>(null);
  const [selectedStudent, setSelectedStudent] = useState("");
  const [selectedYear, setSelectedYear] = useState("");
  const [description, setDescription] = useState("Tuition fees");
  const [amount, setAmount] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [notes, setNotes] = useState("");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [payerName, setPayerName] = useState("");
  const [reference, setReference] = useState("");

  const activeYear = useMemo(() => years.find(year => year.status === "active") ?? years[0], [years]);
  const loadInvoices = useCallback(async () => {
    if (!canRead) { setInvoices([]); setLoading(false); return; }
    setLoading(true); setLoadError("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/invoices?limit=100&offset=0`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, cache: "no-store",
      });
      if (!response.ok) throw new Error(response.status === 403 ? "Your account does not have permission to view finance records." : "Finance records could not be loaded. Please try again.");
      const body: unknown = await response.json();
      if (!isRecord(body) || !Array.isArray(body.data)) throw new Error("The finance response was incomplete.");
      const parsed = body.data.filter((row): row is Invoice => isRecord(row)
        && typeof row.invoice_id === "string" && typeof row.invoice_number === "string"
        && typeof row.student_id === "string" && typeof row.currency_code === "string"
        && typeof row.invoice_total === "number" && typeof row.paid_total === "number"
        && typeof row.outstanding_balance === "number"
        && typeof row.issue_date === "string"
      ).map(row => ({
        invoice_id: row.invoice_id, invoice_number: row.invoice_number, student_id: row.student_id,
        issue_date: row.issue_date, due_date: typeof row.due_date === "string" ? row.due_date : null,
        currency_code: row.currency_code, invoice_total: row.invoice_total,
        paid_total: row.paid_total, outstanding_balance: row.outstanding_balance,
      }));
      if (parsed.length !== body.data.length) throw new Error("EduManager received an invalid finance record.");
      setInvoices(parsed);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Finance records could not be loaded.");
    } finally { setLoading(false); }
  }, [schoolId, accessToken, canRead]);

  useEffect(() => { void loadInvoices(); }, [loadInvoices]);
  useEffect(() => {\n    setSelectedStudent(""); setSelectedYear(activeYear?.id ?? ""); setDraft(null); setPaymentInvoice(null);\n  }, [schoolId, activeYear?.id]);

  const outstandingTotal = invoices.reduce((total, invoice) => total + invoice.outstanding_balance, 0);
  const paidTotal = invoices.reduce((total, invoice) => total + invoice.paid_total, 0);
  const currency = invoices[0]?.currency_code ?? "MWK";

  async function createDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setActionError(""); setNotice("");
    const parsedAmount = Number(amount);
    if (!selectedStudent || !selectedYear || !description.trim() || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setBusy(false); setActionError("Complete the student, academic year, description and amount."); return;
    }
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/invoices`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          studentId: selectedStudent, academicYearId: selectedYear, dueDate: dueDate || null, notes,
          lines: [{ description: description.trim(), quantity: 1, unitAmount: parsedAmount }],
        }),
      });
      const body: unknown = await response.json();
      if (!response.ok || !isRecord(body) || !isRecord(body.data)
        || typeof body.data.invoice_id !== "string" || typeof body.data.invoice_number !== "string") {
        throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The draft invoice could not be created.");
      }
      setDraft({ invoice_id: body.data.invoice_id, invoice_number: body.data.invoice_number, status: "draft", currency_code: typeof body.data.currency_code === "string" ? body.data.currency_code : currency, studentName: studentName(students.find(student => student.id === selectedStudent)), amount: parsedAmount });
      setNotice(`Draft ${body.data.invoice_number} created. Review it, then issue it when ready.`);
      setShowCreate(false); setAmount(""); setNotes("");
    } catch (error) { setActionError(error instanceof Error ? error.message : "The draft invoice could not be created."); }
    finally { setBusy(false); }
  }

  async function issueDraft() {
    if (!draft) return;
    setBusy(true); setActionError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/invoices/${encodeURIComponent(draft.invoice_id)}/issue`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The invoice could not be issued.");
      setNotice(`Invoice ${draft.invoice_number} has been issued.`); setDraft(null); await loadInvoices();
    } catch (error) { setActionError(error instanceof Error ? error.message : "The invoice could not be issued."); }
    finally { setBusy(false); }
  }

  async function recordPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!paymentInvoice) return;
    setBusy(true); setActionError(""); setNotice("");
    const parsedAmount = Number(paymentAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > paymentInvoice.outstanding_balance) {
      setBusy(false); setActionError("Enter an amount greater than zero and no more than the outstanding balance."); return;
    }
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/payments`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ invoiceId: paymentInvoice.invoice_id, amount: parsedAmount, paymentMethod, payerName, reference }),
      });
      const body: unknown = await response.json();
      if (!response.ok || !isRecord(body) || !isRecord(body.data)) {
        throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The payment could not be recorded.");
      }
      const receipt = typeof body.data.receipt_number === "string" ? body.data.receipt_number : "Receipt issued";
      setNotice(`Payment recorded successfully. Receipt: ${receipt}.`);
      setPaymentInvoice(null); setPaymentAmount(""); setPayerName(""); setReference("");
      await loadInvoices();
    } catch (error) { setActionError(error instanceof Error ? error.message : "The payment could not be recorded."); }
    finally { setBusy(false); }
  }

  if (!canRead) return <section className="workspace-card"><div className="workspace-empty"><span><Wallet size={21} /></span><strong>Finance overview is restricted</strong><p>Your current school permissions do not include finance:read. Ask the school administrator to update your access.</p></div></section>;

  return <div className="finance-workspace">
    <div className="finance-summary-grid">
      <article className="workspace-card"><span><CircleDollarSign size={18} /></span><div><small>Outstanding balance</small><strong>{formatMoney(outstandingTotal, currency)}</strong></div></article>
      <article className="workspace-card"><span><Wallet size={18} /></span><div><small>Payments allocated</small><strong>{formatMoney(paidTotal, currency)}</strong></div></article>
      <article className="workspace-card"><span><ReceiptText size={18} /></span><div><small>Issued invoices</small><strong>{invoices.length}</strong></div></article>
    </div>

    {notice && <div className="finance-message finance-success"><CheckCircle2 size={16} />{notice}</div>}
    {actionError && <div className="finance-message finance-error"><AlertCircle size={16} />{actionError}</div>}
    {draft && <section className="workspace-card finance-draft-card"><div><span className="workspace-eyebrow">DRAFT READY</span><h2>{draft.invoice_number}</h2><p>{draft.studentName} · {formatMoney(draft.amount, draft.currency_code)}. This invoice is still a draft. Issuing it will make it visible in the parent fee statement and lock its line items.</p></div><div className="finance-draft-actions"><button className="workspace-secondary" onClick={() => setDraft(null)} disabled={busy}>Keep as draft</button><button className="workspace-primary" onClick={() => void issueDraft()} disabled={busy}>{busy ? "Issuing…" : "Issue invoice"}</button></div></section>}

    <section className="workspace-card finance-invoice-card">
      <div className="workspace-card-heading"><div><h2>Student invoices</h2><p>Issued invoices and their live outstanding balances</p></div><div className="finance-heading-actions"><button className="workspace-secondary" onClick={() => void loadInvoices()} disabled={loading}><RefreshCw size={14} /> Refresh</button>{canWrite && <button className="workspace-primary compact" onClick={() => { setActionError(""); setShowCreate(value => !value); setSelectedYear(activeYear?.id ?? ""); }}><FilePlus2 size={15} /> Create invoice</button>}</div></div>
      {!canWrite && <p className="finance-read-only-note">You have read-only finance access.</p>}
      {loading ? <div className="workspace-loading"><span className="loading-spinner" />Loading invoices…</div>
        : loadError ? <div className="workspace-error"><strong>Finance records unavailable</strong><p>{loadError}</p><button onClick={() => void loadInvoices()}>Try again</button></div>
        : invoices.length ? <div className="workspace-table-wrap"><table><thead><tr><th>INVOICE</th><th>STUDENT</th><th>ISSUED</th><th>TOTAL</th><th>PAID</th><th>OUTSTANDING</th><th>ACTION</th></tr></thead><tbody>{invoices.map(invoice => {
          const student = students.find(item => item.id === invoice.student_id);
          return <tr key={invoice.invoice_id}><td><strong>{invoice.invoice_number}</strong></td><td>{studentName(student)}<small className="finance-student-id">{student?.student_id_number ?? invoice.student_id}</small></td><td>{invoice.issue_date}</td><td>{formatMoney(invoice.invoice_total, invoice.currency_code)}</td><td>{formatMoney(invoice.paid_total, invoice.currency_code)}</td><td><strong>{formatMoney(invoice.outstanding_balance, invoice.currency_code)}</strong></td><td>{canWrite && invoice.outstanding_balance > 0 && <button className="finance-table-action" onClick={() => { setPaymentInvoice(invoice); setPaymentAmount(String(invoice.outstanding_balance)); setActionError(""); }}>Record payment</button>}</td></tr>;
        })}</tbody></table></div>
        : <div className="workspace-empty"><span><ReceiptText size={21} /></span><strong>No issued invoices yet</strong><p>Once your school creates and issues fee invoices, balances and payments will appear here. EduManager does not display sample finance figures.</p>{canWrite && <button onClick={() => { setShowCreate(true); setSelectedYear(activeYear?.id ?? ""); }}><FilePlus2 size={15} /> Create first invoice</button>}</div>}
    </section>

    {showCreate && <section className="workspace-card finance-form-card"><div className="workspace-card-heading"><div><h2>Create a fee invoice</h2><p>Start with a draft. Review it before issuing it to the student account.</p></div><button className="workspace-secondary" onClick={() => setShowCreate(false)}>Close</button></div>
      {(!students.length || !years.length) ? <p className="finance-read-only-note">An active student and academic year are required. Make sure your account has student-record access and the school has completed its academic setup.</p>
        : <form className="finance-form" onSubmit={createDraft}>
          <label>Student<select required value={selectedStudent} onChange={event => setSelectedStudent(event.target.value)}><option value="">Select student</option>{students.filter(student => student).map(student => <option key={student.id} value={student.id}>{studentName(student)} · {student.student_id_number}</option>)}</select></label>
          <label>Academic year<select required value={selectedYear} onChange={event => setSelectedYear(event.target.value)}><option value="">Select year</option>{years.map(year => <option key={year.id} value={year.id}>{year.name}</option>)}</select></label>
          <label>Fee description<input required maxLength={200} value={description} onChange={event => setDescription(event.target.value)} /></label>
          <label>Amount ({currency})<input required type="number" min="0.01" step="0.01" value={amount} onChange={event => setAmount(event.target.value)} placeholder="e.g. 125000" /></label>
          <label>Due date (optional)<input type="date" value={dueDate} onChange={event => setDueDate(event.target.value)} /></label>
          <label>Notes (optional)<input maxLength={1000} value={notes} onChange={event => setNotes(event.target.value)} /></label>
          <div className="finance-form-actions"><button className="workspace-primary" type="submit" disabled={busy}>{busy ? "Creating draft…" : "Create draft invoice"}</button></div>
        </form>}
    </section>}

    {paymentInvoice && <section className="workspace-card finance-form-card"><div className="workspace-card-heading"><div><h2>Record a payment</h2><p>{paymentInvoice.invoice_number} · Outstanding {formatMoney(paymentInvoice.outstanding_balance, paymentInvoice.currency_code)}</p></div><button className="workspace-secondary" onClick={() => setPaymentInvoice(null)}>Close</button></div>
      <form className="finance-form" onSubmit={recordPayment}>
        <label>Amount received<input required type="number" min="0.01" max={paymentInvoice.outstanding_balance} step="0.01" value={paymentAmount} onChange={event => setPaymentAmount(event.target.value)} /></label>
        <label>Payment method<select value={paymentMethod} onChange={event => setPaymentMethod(event.target.value)}><option value="cash">Cash</option><option value="bank_transfer">Bank transfer</option><option value="mobile_money">Mobile money</option><option value="cheque">Cheque</option><option value="other">Other</option></select></label>
        <label>Payer name (optional)<input maxLength={160} value={payerName} onChange={event => setPayerName(event.target.value)} /></label>
        <label>Reference (optional)<input maxLength={160} value={reference} onChange={event => setReference(event.target.value)} /></label>
        <div className="finance-form-actions"><button className="workspace-primary" type="submit" disabled={busy}>{busy ? "Recording…" : "Record payment"}</button></div>
      </form>
    </section>}
  </div>;
}
