import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { AlertCircle, CheckCircle2, Eye, RefreshCw, RotateCcw, X } from "lucide-react";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");
type Payment = {
  id: string; receipt_number: string; amount: number; currency_code: string; payment_method: string;
  status: string; payer_name: string; reference: string; notes: string; paid_at: string; created_at: string;
  reversal_reason?: string | null; reversed_at?: string | null;
};
type Allocation = { allocationType?: string; invoiceId?: string | null; invoiceNumber?: string | null; studentId: string; studentName: string; academicYearId?: string; academicYearName?: string | null; amount: number };
type ChargeAllocation = { chargeId: string; description: string; academicYearId: string; amount: number };
type ReceiptDetails = {
  id: string; receiptNumber: string; amount: number; currencyCode: string; paymentMethod: string; status: string;
  payerName: string; reference: string; notes: string; paidAt: string; recordedAt: string; recordedBy: string;
  reversedAt: string | null; reversalReason: string; reversalDate?: string | null; cashEffectConfirmed?: boolean;
  allocations: Allocation[]; chargeAllocations?: ChargeAllocation[];
};
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function paymentMethodLabel(method: string, notes?: string | null) {
  return method === "paychangu" || notes?.startsWith("PayChangu checkout") ? "PayChangu" : method.replaceAll("_", " ");
}
function money(amount: number, currency: string) {
  try { return new Intl.NumberFormat("en-MW", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount); }
  catch { return `${currency} ${amount.toLocaleString("en-MW")}`; }
}

export default function FinancePaymentRegister({ schoolId, accessToken, canRead, canWrite, manualOnly = false, studentId }: {
  schoolId: string; accessToken: string; canRead: boolean; canWrite: boolean; manualOnly?: boolean; studentId?: string;
}) {
  const [payments, setPayments] = useState<Payment[]>([]);
  const activeScope = useRef({ schoolId, accessToken, canRead, studentId });
  activeScope.current = { schoolId, accessToken, canRead, studentId };
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [receipt, setReceipt] = useState<ReceiptDetails | null>(null);
  const [receiptLoading, setReceiptLoading] = useState("");
  const [reversing, setReversing] = useState<Payment | null>(null);
  const [reason, setReason] = useState("");
  const [confirmCashEffect, setConfirmCashEffect] = useState(false);
  const [reversalDate, setReversalDate] = useState(() => new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Blantyre", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date()));
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const requestSchoolId = schoolId;
    const requestAccessToken = accessToken;
    const requestCanRead = canRead;
    const requestStudentId = studentId;
    const isCurrent = () => activeScope.current.schoolId === requestSchoolId
      && activeScope.current.accessToken === requestAccessToken
      && activeScope.current.canRead === requestCanRead
      && activeScope.current.studentId === requestStudentId;
    if (!canRead) { setPayments([]); setLoading(false); setError(""); return; }
    setLoading(true); setError("");
    try {
      const all: Payment[] = [];
      let complete = false;
      for (let offset = 0; offset <= 10000; offset += 100) {
        const query = new URLSearchParams({ limit: "100", offset: String(offset) });
        if (requestStudentId) query.set("studentId", requestStudentId);
        const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(requestSchoolId)}/finance/payments?${query.toString()}`, {
          headers: { Authorization: `Bearer ${requestAccessToken}`, Accept: "application/json" }, cache: "no-store",
        });
        const body: unknown = await response.json().catch(() => null);
        if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "Payment history could not be loaded.");
        if (!isRecord(body) || !Array.isArray(body.data)) throw new Error("The payment register response was incomplete.");
        const rows = body.data.filter((row): row is Payment => isRecord(row)
          && typeof row.id === "string" && typeof row.receipt_number === "string"
          && typeof row.amount === "number" && typeof row.currency_code === "string"
          && typeof row.payment_method === "string" && typeof row.status === "string"
          && typeof row.paid_at === "string" && typeof row.created_at === "string")
          .map(row => ({ ...row, payer_name: typeof row.payer_name === "string" ? row.payer_name : "",
            reference: typeof row.reference === "string" ? row.reference : "", notes: typeof row.notes === "string" ? row.notes : "",
            reversal_reason: typeof row.reversal_reason === "string" ? row.reversal_reason : "",
            reversed_at: typeof row.reversed_at === "string" ? row.reversed_at : null }));
        if (rows.length !== body.data.length) throw new Error("EduManager received an invalid payment record.");
        all.push(...rows);
        if (all.length > 10000) throw new Error("This school has more than 10,000 payment records. Narrow the register before continuing.");
        if (body.data.length < 100) { complete = true; break; }
      }
      if (!complete) throw new Error("This school has more than 10,000 payment records. Narrow the register before continuing.");
      if (isCurrent()) setPayments(all);
    } catch (e) { if (isCurrent()) setError(e instanceof Error ? e.message : "Payment history could not be loaded."); }
    finally { if (isCurrent()) setLoading(false); }
  }, [schoolId, accessToken, canRead, studentId]);

  useEffect(() => { setPayments([]); setReceipt(null); setReversing(null); void load(); }, [load]);

  async function viewReceipt(payment: Payment) {
    const requestSchoolId = schoolId;
    const requestAccessToken = accessToken;
    const isCurrent = () => activeScope.current.schoolId === requestSchoolId
      && activeScope.current.accessToken === requestAccessToken
      && activeScope.current.studentId === studentId;
    setReceiptLoading(payment.id); setError("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(requestSchoolId)}/finance/payments/${encodeURIComponent(payment.id)}/receipt`, {
        headers: { Authorization: `Bearer ${requestAccessToken}`, Accept: "application/json" }, cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The receipt could not be opened.");
      const data = isRecord(body) && isRecord(body.data) ? body.data : null;
      if (!data || typeof data.receiptNumber !== "string" || typeof data.amount !== "number" || !Array.isArray(data.allocations)) {
        throw new Error("The receipt details were incomplete.");
      }
      if (isCurrent()) setReceipt({
        id: String(data.id ?? payment.id), receiptNumber: data.receiptNumber, amount: data.amount,
        currencyCode: typeof data.currencyCode === "string" ? data.currencyCode : payment.currency_code,
        paymentMethod: typeof data.paymentMethod === "string" ? data.paymentMethod : payment.payment_method,
        status: typeof data.status === "string" ? data.status : payment.status,
        payerName: typeof data.payerName === "string" ? data.payerName : "",
        reference: typeof data.reference === "string" ? data.reference : "",
        notes: typeof data.notes === "string" ? data.notes : "",
        paidAt: typeof data.paidAt === "string" ? data.paidAt : payment.paid_at,
        recordedAt: typeof data.recordedAt === "string" ? data.recordedAt : payment.created_at,
        recordedBy: typeof data.recordedBy === "string" ? data.recordedBy : "School finance team",
        reversedAt: typeof data.reversedAt === "string" ? data.reversedAt : null,
        reversalReason: typeof data.reversalReason === "string" ? data.reversalReason : "",
        reversalDate: typeof data.reversalDate === "string" ? data.reversalDate : null,
        cashEffectConfirmed: data.cashEffectConfirmed === true,
        allocations: data.allocations.filter((item): item is Allocation => isRecord(item)
          && typeof item.studentId === "string" && typeof item.studentName === "string" && typeof item.amount === "number")
          .map(item=>({...item,academicYearName:typeof item.academicYearName==="string"?item.academicYearName:null})),
        chargeAllocations: Array.isArray(data.chargeAllocations) ? data.chargeAllocations.filter((item): item is ChargeAllocation => isRecord(item)
          && typeof item.chargeId === "string" && typeof item.description === "string"
          && typeof item.academicYearId === "string" && typeof item.amount === "number") : [],
      });
    } catch (e) { if (isCurrent()) setError(e instanceof Error ? e.message : "The receipt could not be opened."); }
    finally { if (isCurrent()) setReceiptLoading(""); }
  }

  async function reversePayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reversing || !canWrite || manualOnly || busy || !reversalDate || !confirmCashEffect || reason.trim().length < 3) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/payments/${encodeURIComponent(reversing.id)}/reverse`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ reversalDate, reason: reason.trim(), confirmCashEffect }),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The payment could not be reversed.");
      setNotice(`Receipt ${reversing.receipt_number} was marked reversed. Any linked ledger entry was reversed; EduManager did not physically refund money.`);
      setReversing(null); setReason(""); setConfirmCashEffect(false); setReceipt(null); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "The payment could not be reversed."); }
    finally { setBusy(false); }
  }

  if (!canRead) return null;
  return <section className="fa-payment-register">
    <div className="fa-payment-heading"><div><h3>Payment register</h3><p>Receipts, payment methods, references and reversal history.</p></div><button type="button" onClick={()=>void load()} disabled={loading}><RefreshCw size={14}/> Refresh</button></div>
    {error && <div className="fa-accounting-alert error"><AlertCircle size={15}/>{error}</div>}
    {notice && <div className="fa-accounting-alert success"><CheckCircle2 size={15}/>{notice}</div>}
    {loading ? <p className="fa-accounting-empty">Loading payment history…</p> : payments.length ? <div className="fa-accounting-table-wrap"><table><thead><tr><th>RECEIPT</th><th>DATE</th><th>PAYER</th><th>METHOD</th><th>REFERENCE</th><th>AMOUNT</th><th>STATUS</th><th>ACTIONS</th></tr></thead><tbody>{payments.map(payment=><tr key={payment.id}>
      <td><strong>{payment.receipt_number}</strong>{payment.notes && <small className="fa-payment-note">{payment.notes}</small>}</td>
      <td>{new Date(payment.paid_at).toLocaleDateString("en-MW",{timeZone:"Africa/Blantyre"})}</td>
      <td>{payment.payer_name || "—"}</td><td>{paymentMethodLabel(payment.payment_method,payment.notes)}</td><td>{payment.reference || "—"}</td>
      <td>{money(payment.amount,payment.currency_code)}</td><td><span className={"fa-status "+(payment.status === "reversed" ? "closed" : "open")}>{payment.status}</span>{payment.reversal_reason && <small className="fa-payment-note">{payment.reversal_reason}</small>}</td>
      <td><div className="fa-payment-actions"><button type="button" onClick={()=>void viewReceipt(payment)} disabled={receiptLoading===payment.id}><Eye size={13}/> Receipt</button>{canWrite && !manualOnly && payment.status === "confirmed" && <button type="button" onClick={()=>{setReversing(payment);setReason("");setConfirmCashEffect(false);setReversalDate(new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Blantyre",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date()));}}><RotateCcw size={13}/> Reverse</button>}</div></td>
    </tr>)}</tbody></table></div> : <p className="fa-accounting-empty">No payment receipts have been recorded yet.</p>}
    {receipt && <div className="fa-receipt-detail">
      <div className="fa-payment-heading"><div><span className="fa-receipt-kicker">PAYMENT RECEIPT</span><h3>{receipt.receiptNumber}</h3></div><button type="button" onClick={()=>setReceipt(null)} aria-label="Close receipt"><X size={15}/></button></div>
      <div className="fa-receipt-grid"><div><span>Amount received</span><strong>{money(receipt.amount,receipt.currencyCode)}</strong></div><div><span>Paid by</span><strong>{receipt.payerName || "—"}</strong></div><div><span>Payment method</span><strong>{paymentMethodLabel(receipt.paymentMethod,receipt.notes)}</strong></div><div><span>Recorded by</span><strong>{receipt.recordedBy}</strong></div><div><span>Payment date</span><strong>{new Date(receipt.paidAt).toLocaleString("en-MW",{timeZone:"Africa/Blantyre"})}</strong></div><div><span>Transaction reference</span><strong>{receipt.reference || "—"}</strong></div></div>
      {receipt.allocations.length>0 && <div className="fa-receipt-allocations"><strong>Allocated to</strong>{receipt.allocations.map((item,index)=><div key={item.studentId+index}><span>{item.studentName}{item.invoiceNumber ? " · "+item.invoiceNumber : item.academicYearName ? " · "+item.academicYearName+" student account" : item.academicYearId ? " · student account" : ""}</span><b>{money(item.amount,receipt.currencyCode)}</b></div>)}</div>}
      {receipt.chargeAllocations?.length ? <div className="fa-receipt-allocations"><strong>Applied to fee charges</strong>{receipt.chargeAllocations.map(item=><div key={item.chargeId}><span>{item.description}</span><b>{money(item.amount,receipt.currencyCode)}</b></div>)}</div> : null}
      {receipt.notes && <p className="fa-receipt-notes">{receipt.notes}</p>}
      {receipt.reversalReason && <p className="fa-receipt-notes">Reversal reason: {receipt.reversalReason}</p>}
      {receipt.reversalDate && <p className="fa-receipt-notes">Accounting reversal date: {receipt.reversalDate}</p>}
      {receipt.cashEffectConfirmed && <p className="fa-receipt-notes">Cash-effect acknowledgement was recorded when this receipt was reversed.</p>}
    </div>}
    {reversing && <div className="fa-reversal-panel"><div><strong>Reverse receipt {reversing.receipt_number}?</strong><p>If this receipt was posted to the ledger, the reversal creates the opposite entry, reducing cash, bank or mobile-money balance and restoring the student receivable. EduManager does not physically refund money.</p><p>Only proceed if no funds were received for this receipt, or the funds were actually returned. If the money was received and should be reallocated to another student or charge, do not reverse this receipt.</p></div><form onSubmit={reversePayment}><label>Accounting reversal date<input type="date" required value={reversalDate} onChange={e=>setReversalDate(e.target.value)}/></label><label>Reason for reversal<textarea required minLength={3} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)} placeholder="Explain why this receipt must be reversed."/></label><label className="fa-reversal-confirm"><input type="checkbox" checked={confirmCashEffect} onChange={e=>setConfirmCashEffect(e.target.checked)}/> I confirm no funds were received for this receipt, or the funds were returned, so voiding the receipt and any related cash/bank ledger effect is correct.</label><div><button type="button" onClick={()=>{setReversing(null);setConfirmCashEffect(false);}} disabled={busy}>Cancel</button><button type="submit" disabled={busy || !reversalDate || !confirmCashEffect || reason.trim().length<3}>{busy ? "Reversing…" : "Confirm reversal"}</button></div></form></div>}
  </section>;
}
