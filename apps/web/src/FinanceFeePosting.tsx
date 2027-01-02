import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

const API = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");
type Charge = { id: string; studentId: string; academicYearId: string; categoryId: string; amount: number; allocated: number; currencyCode: string; posted: boolean };
type Payment = { id: string; studentId: string; academicYearId: string; amount: number; currencyCode: string; receiptNumber: string; paymentMethod: string; posted: boolean };
type Period = { id: string; name: string; status: string };
type Account = { id: string; account_code: string; account_name: string; account_type: string; system_key: string | null; allow_posting: boolean; is_active: boolean };
type Workspace = { charges: Charge[]; payments: Payment[] };
const empty: Workspace = { charges: [], payments: [] };
const depositAccountKeyByMethod: Record<string, string> = {
  cash: "cash_on_hand",
  bank_transfer: "bank_accounts",
  cheque: "bank_accounts",
  mobile_money: "mobile_money_clearing",
  airtel_money: "mobile_money_clearing",
  mpamba: "mobile_money_clearing",
  paychangu: "paychangu_clearing",
};
function isRecord(v: unknown): v is Record<string, unknown> { return typeof v === "object" && v !== null && !Array.isArray(v); }
function today() { return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Blantyre", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }

export default function FinanceFeePosting({ schoolId, accessToken, canRead, canWrite, periods, accounts, onPosted }: {
  schoolId: string; accessToken: string; canRead: boolean; canWrite: boolean; periods: Period[]; accounts: Account[]; onPosted: () => void;
}) {
  const [data, setData] = useState<Workspace>(empty);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [chargeId, setChargeId] = useState("");
  const [paymentId, setPaymentId] = useState("");
  const [periodId, setPeriodId] = useState("");
  const [entryDate, setEntryDate] = useState(today);
  const [depositId, setDepositId] = useState("");
  const [amounts, setAmounts] = useState<Record<string,string>>({});
  const scope = useRef({ schoolId, accessToken, canRead });
  scope.current = { schoolId, accessToken, canRead };
  const load = useCallback(async () => {
    const current = () => scope.current.schoolId === schoolId && scope.current.accessToken === accessToken && scope.current.canRead === canRead;
    if (!canRead) return;
    try {
      const res = await fetch(`${API}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/accounting/fees`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" });
      const body: unknown = await res.json();
      if (!res.ok || !isRecord(body) || !isRecord(body.data) || !Array.isArray(body.data.charges) || !Array.isArray(body.data.payments)) throw new Error("Fee accounting workspace could not be loaded.");
      if (current()) setData(body.data as Workspace);
    } catch (e) { if (current()) setError(e instanceof Error ? e.message : "Fee accounting workspace unavailable."); }
  }, [schoolId, accessToken, canRead]);
  useEffect(() => { setData(empty); setChargeId(""); setPaymentId(""); setAmounts({}); setDepositId(""); setError(""); setNotice(""); void load(); }, [load]);
  const payment = data.payments.find(p => p.id === paymentId);
  const eligible = data.charges.filter(c => payment && c.studentId === payment.studentId && c.academicYearId === payment.academicYearId && c.currencyCode === payment.currencyCode && c.posted);
  const openPeriods = periods.filter(p => p.status === "open");
  const depositSystemKey = payment ? depositAccountKeyByMethod[payment.paymentMethod] ?? "" : "";
  const isOtherPayment = payment?.paymentMethod === "other";
  const postingAccounts = accounts.filter(a => a.is_active && a.allow_posting
    && a.account_type === "asset"
    && ["cash_on_hand", "bank_accounts", "mobile_money_clearing"].includes(String(a.system_key))
    && (isOtherPayment || a.system_key === depositSystemKey));
  async function submit(event: FormEvent, kind: "charge" | "payment") {
    event.preventDefault(); if (!canWrite || busy) return;
    const school = schoolId, token = accessToken;
    const current = () => scope.current.schoolId === school && scope.current.accessToken === token && scope.current.canRead;
    setError(""); setNotice("");
    const allocations = eligible.filter(c => Number(amounts[c.id]) > 0).map(c => ({ chargeId: c.id, amount: Number(amounts[c.id]) }));
    if (kind === "payment" && (!payment || !allocations.length || Math.round(allocations.reduce((s,a) => s+a.amount,0)*100) !== Math.round(payment.amount*100))) {
      setError("Allocate the full receipt amount to posted charges."); return;
    }
    setBusy(true);
    try {
      const id = kind === "charge" ? chargeId : paymentId;
      const path = kind === "charge" ? "fee-charges" : "fee-payments";
      const res = await fetch(`${API}/api/v1/schools/${encodeURIComponent(school)}/finance/accounting/${path}/${encodeURIComponent(id)}/post`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ periodId, entryDate, ...(kind === "payment" ? { depositAccountId: depositId, allocations } : {}) }),
      });
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "Posting failed.");
      if (current()) { setNotice("Journal posted successfully."); setChargeId(""); setPaymentId(""); setAmounts({}); setDepositId(""); await load(); onPosted(); }
    } catch (e) { if (current()) setError(e instanceof Error ? e.message : "Posting failed."); }
    finally { setBusy(false); }
  }
  if (!canRead) return null;
  return <section className="fa-accounting-panel">
    <div className="fa-accounting-panel-heading"><div><h3>Student fee ledger posting</h3><p>Recognise charges and clear receivables using confirmed receipts.</p></div></div>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <p>{data.charges.filter(c => !c.posted).length} unposted charges · {data.payments.filter(p => !p.posted).length} unposted receipts</p>
    {canWrite && <>
      <div className="fa-journal-form">
        <label>Open financial period<select value={periodId} onChange={e => setPeriodId(e.target.value)}><option value="">Select period</option>{openPeriods.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label>Posting date<input type="date" value={entryDate} onChange={e => setEntryDate(e.target.value)}/></label>
      </div>
      <form className="fa-journal-form" onSubmit={e => void submit(e,"charge")}>
        <label>Unposted student charge<select required value={chargeId} onChange={e => setChargeId(e.target.value)}><option value="">Select charge</option>{data.charges.filter(c => !c.posted).map(c => <option key={c.id} value={c.id}>{c.studentId} · {c.categoryId} · {c.currencyCode} {c.amount}</option>)}</select></label>
        <div className="fa-journal-submit"><button disabled={busy || !periodId || !entryDate || !chargeId}>Post charge</button></div>
      </form>
      <form className="fa-journal-form" onSubmit={e => void submit(e,"payment")}>
        <label>Unposted receipt<select required value={paymentId} onChange={e => { setPaymentId(e.target.value); setAmounts({}); setDepositId(""); }}><option value="">Select receipt</option>{data.payments.filter(p => !p.posted).map(p => <option key={p.id} value={p.id}>{p.receiptNumber} · {p.currencyCode} {p.amount}</option>)}</select></label>
        <label>Deposit account<select required value={depositId} disabled={!payment || (!depositSystemKey && !isOtherPayment) || !postingAccounts.length} onChange={e => setDepositId(e.target.value)}><option value="">{!payment ? "Select a receipt first" : !depositSystemKey && !isOtherPayment ? "Unsupported payment method" : !postingAccounts.length ? "No eligible deposit account configured" : isOtherPayment ? "Select cash, bank or mobile-money account" : "Select matching account"}</option>{postingAccounts.map(a => <option key={a.id} value={a.id}>{a.account_code} · {a.account_name}</option>)}</select></label>
        {payment && !depositSystemKey && !isOtherPayment && <p role="status">Ledger posting is not configured for {payment.paymentMethod} receipts. The accounting mapping must be added before this receipt can be posted.</p>}
        {payment && (depositSystemKey || isOtherPayment) && !postingAccounts.length && <p role="status">No active eligible deposit account is available for this payment method. Check the chart of accounts before posting.</p>}
        {payment && <><p>Allocate the full receipt to the student's posted charges.</p>{eligible.map(c => <label key={c.id}>{c.categoryId} · {c.currencyCode} {Math.max(0,Number(c.amount)-Number(c.allocated))} remaining<input type="number" min="0" step="0.01" max={Math.max(0,Number(c.amount)-Number(c.allocated))} value={amounts[c.id] ?? ""} onChange={e => setAmounts(old => ({ ...old, [c.id]: e.target.value }))}/></label>)}</>}
        <div className="fa-journal-submit"><button disabled={busy || !periodId || !entryDate || !paymentId || !depositId}>Allocate and post receipt</button></div>
      </form>
    </>}
  </section>;
}
