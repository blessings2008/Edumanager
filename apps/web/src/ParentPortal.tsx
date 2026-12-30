import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, ArrowRight, Bell, BookOpen, Eye, LayoutDashboard, EyeOff, GraduationCap, LockKeyhole, ReceiptText, ShieldCheck } from "lucide-react";
import "./parent-portal.css";
import { PortalSkeleton } from "./Skeleton";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");

type PortalData = {
  student: { name: string; studentIdNumber: string; schoolName: string; className?: string | null };
  fees: { currency: string; outstanding: number | null; totalBilled: number | null; totalPaid: number | null; available: boolean; invoices: Array<{ invoiceNumber: string; issueDate: string; dueDate: string | null; total: number; paid: number; outstanding: number; currency: string }>; payments: Array<{ date: string; reference?: string | null; amount: number; description?: string | null }> };
  resultsAvailable: boolean;
  results: Array<{ examination: string; academicYear?: string | null; publishedAt?: string | null; subjects: Array<{ subject: string; score?: number | null; grade?: string | null; remark?: string | null }> }>;
  notices: Array<{ title: string; body: string; category: string; pinned: boolean; publishedAt: string | null }>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function parsePortalData(value: unknown): PortalData | null {
  if (!isRecord(value) || !isRecord(value.student) || !isRecord(value.fees) || !Array.isArray(value.results)) return null;
  const student = value.student;
  const fees = value.fees;
  if (typeof student.name !== "string" || typeof student.studentIdNumber !== "string" || typeof student.schoolName !== "string"
    || typeof fees.currency !== "string" || !(typeof fees.outstanding === "number" || fees.outstanding === null) || !(typeof fees.totalPaid === "number" || fees.totalPaid === null)
    || !Array.isArray(fees.payments)) return null;
  const payments = fees.payments.map((item) => {
    if (!isRecord(item) || typeof item.amount !== "number") return null;
    const date = typeof item.paidAt === "string" ? item.paidAt : typeof item.date === "string" ? item.date : "";
    if (!date) return null;
    const reference = typeof item.receiptNumber === "string" ? item.receiptNumber : typeof item.reference === "string" ? item.reference : null;
    const description = typeof item.method === "string" ? item.method.replaceAll("_", " ") : typeof item.description === "string" ? item.description : null;
    return { date, amount: item.amount, reference, description };
  });
  const invoices = Array.isArray(fees.invoices) ? fees.invoices.map((item) => {
    if (!isRecord(item) || typeof item.invoiceNumber !== "string" || typeof item.issueDate !== "string"
      || typeof item.total !== "number" || typeof item.paid !== "number" || typeof item.outstanding !== "number"
      || typeof item.currency !== "string") return null;
    return { invoiceNumber: item.invoiceNumber, issueDate: item.issueDate, dueDate: typeof item.dueDate === "string" ? item.dueDate : null, total: item.total, paid: item.paid, outstanding: item.outstanding, currency: item.currency };
  }) : [];
  if (invoices.some((invoice) => invoice === null)) return null;
  const results = value.results.map((item) => {
    if (!isRecord(item) || typeof item.examination !== "string" || !Array.isArray(item.subjects)) return null;
    const subjects = item.subjects.map((subject) => {
      if (!isRecord(subject) || typeof subject.subject !== "string") return null;
      return { subject: subject.subject, score: typeof subject.score === "number" ? subject.score : null, grade: typeof subject.grade === "string" ? subject.grade : null, remark: typeof subject.remark === "string" ? subject.remark : null };
    });
    if (subjects.some((subject) => subject === null)) return null;
    return { examination: item.examination, academicYear: typeof item.academicYear === "string" ? item.academicYear : null, publishedAt: typeof item.publishedAt === "string" ? item.publishedAt : null, subjects: subjects as NonNullable<(typeof subjects)[number]>[] };
  });
  if (payments.some((payment) => payment === null) || results.some((result) => result === null)) return null;
  const notices = Array.isArray(value.notices) ? value.notices.map((item) => {
    if (!isRecord(item) || typeof item.title !== "string" || typeof item.body !== "string"
      || typeof item.category !== "string") return null;
    return { title: item.title, body: item.body, category: item.category,
      pinned: item.pinned === true, publishedAt: typeof item.publishedAt === "string" ? item.publishedAt : null };
  }) : [];
  if (notices.some((notice) => notice === null)) return null;
  return {
    student: { name: student.name, studentIdNumber: student.studentIdNumber, schoolName: student.schoolName, className: typeof student.className === "string" ? student.className : null },
    fees: { currency: fees.currency, outstanding: fees.outstanding as number | null, totalBilled: typeof fees.totalBilled === "number" ? fees.totalBilled : null, totalPaid: fees.totalPaid as number | null, available: fees.available === true, invoices: invoices as PortalData["fees"]["invoices"], payments: payments as PortalData["fees"]["payments"] },
    resultsAvailable: value.resultsAvailable === true,
    results: results as PortalData["results"],
    notices: notices as PortalData["notices"],
  };
}
function money(amount: number, currency: string) {
  return new Intl.NumberFormat("en-MW", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount);
}
function dateLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("en-MW", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Blantyre" }).format(date);
}

export default function ParentPortal() {
  const [studentId, setStudentId] = useState("");
  const [accessCode, setAccessCode] = useState("");
  const [showAccessCode, setShowAccessCode] = useState(false);
  const [setupMode, setSetupMode] = useState(false);
  const [activationCode, setActivationCode] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessageText] = useState("");
  const [messageTone, setMessageTone] = useState<"success" | "error" | "warning" | "info">("error");
  const setMessage = (value: string, tone: "success" | "error" | "warning" | "info" = "error") => {
    setMessageText(value);
    setMessageTone(tone);
  };
  const [data, setData] = useState<PortalData | null>(null);
  const [section, setSection] = useState<"overview" | "fees" | "results" | "notices">("overview");
  const [sessionLoading, setSessionLoading] = useState(true);
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentBusy, setPaymentBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void fetch(`${API_URL}/api/v1/parent/session`, { credentials: "include", cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return null;
        const body: unknown = await response.json();
        return parsePortalData(isRecord(body) ? body.data : body);
      })
      .then((parsed) => { if (active && parsed) setData(parsed); })
      .catch(() => { /* A missing session simply leaves the sign-in screen visible. */ })
      .finally(() => { if (active) setSessionLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("feePayment")) {
      const status = params.get("status");
      if (status === "success") setMessage("Payment confirmed. Your fee balance has been refreshed.", "success");
      else if (status === "failed") setMessage("The payment was cancelled or failed. No fee payment was recorded.");
      else setMessage("Your payment is still being verified. Refresh your account shortly to check the updated balance.", "warning");
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  async function handleParentFeePayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amount = Number(paymentAmount);
    const outstanding = data?.fees.outstanding;
    if (!Number.isSafeInteger(amount) || amount <= 0 || outstanding === null || outstanding === undefined || amount > outstanding) {
      setMessage("Enter a whole MWK amount no greater than the outstanding balance.");
      return;
    }
    setPaymentBusy(true);
    setMessage("");
    try {
      const response = await fetch(`${API_URL}/api/v1/parent/fee-checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ amount, requestId: crypto.randomUUID() }),
        credentials: "include",
        cache: "no-store",
      });
      const body: unknown = await response.json();
      if (!response.ok || !isRecord(body) || !isRecord(body.data) || typeof body.data.checkoutUrl !== "string") {
        throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "We couldn't start the payment. Please try again.");
      }
      window.location.assign(body.data.checkoutUrl);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "We couldn't start the payment. Please try again.");
      setPaymentBusy(false);
    }
  }

  async function handleSignOut() {
    try {
      const response = await fetch(`${API_URL}/api/v1/parent/session`, { method: "DELETE", credentials: "include", cache: "no-store" });
      if (!response.ok) throw new Error("Sign-out could not be completed.");
      setData(null);
      setStudentId("");
      setAccessCode("");
      setShowAccessCode(false);
      setSection("overview");
      setMessage("");
    } catch {
      setMessage("We couldn't complete sign-out. Check your connection and try again.");
    }
  }

  async function handlePinSetup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`${API_URL}/api/v1/parent/access/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ studentIdNumber: studentId.trim(), activationCode: activationCode.trim(), pin: newPin, confirmPin }),
        cache: "no-store",
        credentials: "include",
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "We couldn't set up your PIN. Check the details and try again.");
      setAccessCode(newPin);
      setActivationCode("");
      setNewPin("");
      setConfirmPin("");
      setSetupMode(false);
      setMessage("Your PIN has been set. You can now sign in with your student ID and new PIN.", "success");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to set up your PIN. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    setData(null);
    try {
      const response = await fetch(`${API_URL}/api/v1/parent/access/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ studentIdNumber: studentId.trim(), accessCode: accessCode.trim() }),
        cache: "no-store",
        credentials: "include",
      });
      if (response.status === 401 || response.status === 404) throw new Error("We couldn't verify those details. Check the student ID and access code, then try again.");
      if (response.status === 429) throw new Error("Too many attempts. Please wait a little before trying again.");
      if (response.status === 503) throw new Error("The Parent Portal is not available yet. Please contact the school office for assistance.");
      if (!response.ok) throw new Error("We couldn't load the student account. Please try again later.");
      // Verification already creates the server-side session and returns the
      // authorized dashboard payload. Do not block sign-in on a second request.
      const verificationBody: unknown = await response.json();
      const parsed = parsePortalData(isRecord(verificationBody) ? verificationBody.data : verificationBody);
      if (!parsed) throw new Error("The school returned an incomplete account record. Please contact the school office.");
      setData(parsed);
      setAccessCode("");
      setShowAccessCode(false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to connect. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (sessionLoading) return <PortalSkeleton />;

  return (
    <main className="parent-page">
      <header className="parent-topbar">
        <a className="parent-brand" href="/" aria-label="EduManager home"><span><GraduationCap size={21} /></span><strong>EduManager</strong></a>
        <span className="parent-top-label">PARENT PORTAL</span>
      </header>
      <section className="parent-shell">
        {!data ? (
          <div className="parent-login-card">
            <div className="parent-icon"><LockKeyhole size={23} /></div>
            <span className="parent-eyebrow">SECURE STUDENT ACCESS</span>
            <h1>Stay connected to your child’s progress.</h1>
            <p className="parent-intro">View outstanding school fees, payment history and published examination results using the details provided by your school.</p>
            {message && <div className={`parent-alert parent-alert--${messageTone}`} role={messageTone === "error" ? "alert" : "status"}>{message}</div>}
            {!setupMode ? <>
              <form onSubmit={handleSubmit} className="parent-form">
                <label htmlFor="parent-student-id">Student ID number</label>
                <input id="parent-student-id" value={studentId} onChange={(event) => setStudentId(event.target.value)} placeholder="Enter the student ID" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required maxLength={80} />
                <label htmlFor="parent-access-code">Parent PIN</label>
                <div className="parent-code-input"><input id="parent-access-code" type={showAccessCode ? "text" : "password"} inputMode="numeric" pattern="[0-9]{4,8}" value={accessCode} onChange={(event) => setAccessCode(event.target.value.replace(/\D/g, "").slice(0, 8))} placeholder="Enter your 4–8 digit PIN" autoComplete="current-password" required minLength={4} maxLength={8} /><button type="button" className="parent-code-visibility" onClick={() => setShowAccessCode(value => !value)} aria-label={showAccessCode ? "Hide PIN" : "Show PIN"}>{showAccessCode ? <EyeOff size={17} /> : <Eye size={17} />}</button></div>
                <button type="submit" disabled={busy || !studentId.trim() || !/^\d{4,8}$/.test(accessCode)}>{busy ? "Verifying details…" : "View student account"} <ArrowLeft className="parent-button-arrow" size={17} /></button>
              </form>
              <button type="button" className="parent-help parent-mode-toggle" onClick={() => { setSetupMode(true); setMessage(""); setAccessCode(""); }}>First time here? Set up your PIN</button>
            </> : <>
              <form onSubmit={handlePinSetup} className="parent-form">
                <label htmlFor="parent-student-id">Student ID number</label>
                <input id="parent-student-id" value={studentId} onChange={(event) => setStudentId(event.target.value)} placeholder="Enter the student ID" autoComplete="username" required maxLength={80} />
                <label htmlFor="parent-activation-code">One-time setup code from your school</label>
                <input id="parent-activation-code" type="password" value={activationCode} onChange={(event) => setActivationCode(event.target.value)} placeholder="Enter the setup code" autoComplete="one-time-code" required minLength={12} maxLength={160} />
                <label htmlFor="parent-new-pin">Choose your PIN (4–8 digits)</label>
                <input id="parent-new-pin" type="password" inputMode="numeric" pattern="[0-9]{4,8}" value={newPin} onChange={(event) => setNewPin(event.target.value.replace(/\D/g, "").slice(0, 8))} placeholder="Create a PIN" autoComplete="new-password" required minLength={4} maxLength={8} />
                <label htmlFor="parent-confirm-pin">Confirm your PIN</label>
                <input id="parent-confirm-pin" type="password" inputMode="numeric" pattern="[0-9]{4,8}" value={confirmPin} onChange={(event) => setConfirmPin(event.target.value.replace(/\D/g, "").slice(0, 8))} placeholder="Re-enter your PIN" autoComplete="new-password" required minLength={4} maxLength={8} />
                <button type="submit" disabled={busy || !studentId.trim() || activationCode.length < 12 || !/^\d{4,8}$/.test(newPin) || newPin !== confirmPin}>{busy ? "Setting up PIN…" : "Set my PIN"}</button>
              </form>
              <button type="button" className="parent-help parent-mode-toggle" onClick={() => { setSetupMode(false); setMessage(""); }}>Back to sign in</button>
            </>}
            <div className="parent-security-note"><ShieldCheck size={17} /><span>Your PIN is protected and only gives access to the linked student account. Avoid sharing it or choosing an easy-to-guess sequence.</span></div>
            <p className="parent-help">Need a one-time setup code or help signing in? Please contact your school office.</p>
          </div>
        ) : (
          <div className="parent-dashboard">
            <button className="parent-back" onClick={() => { void handleSignOut(); }}><ArrowLeft size={16} /> Sign out</button>
            {message && <div className={`parent-alert parent-alert--${messageTone}`} role={messageTone === "error" ? "alert" : "status"}>{message}</div>}
            <div className="parent-student-heading">
              <div className="parent-icon"><GraduationCap size={23} /></div>
              <div><span className="parent-eyebrow">STUDENT ACCOUNT</span><h1>{data.student.name}</h1><p>{data.student.schoolName} · {data.student.studentIdNumber}{data.student.className ? ` · ${data.student.className}` : ""}</p></div>
            </div>
            <div className="parent-tabs" role="tablist" aria-label="Student account sections">
              <button role="tab" aria-selected={section === "overview"} className={section === "overview" ? "active" : ""} onClick={() => setSection("overview")}><LayoutDashboard size={17} /> Overview</button>
              <button role="tab" aria-selected={section === "fees"} className={section === "fees" ? "active" : ""} onClick={() => setSection("fees")}><ReceiptText size={17} /> Fees</button>
              <button role="tab" aria-selected={section === "results"} className={section === "results" ? "active" : ""} onClick={() => setSection("results")}><BookOpen size={17} /> Results</button>
              <button role="tab" aria-selected={section === "notices"} className={section === "notices" ? "active" : ""} onClick={() => setSection("notices")}><Bell size={17} /> Notices{data.notices.length ? ` (${data.notices.length})` : ""}</button>
            </div>
            {section === "overview" ? (
              <section className="parent-content parent-overview">
                <div className="parent-section-title"><h2>Account overview</h2></div>
                <div className="parent-overview-grid">
                  <button type="button" onClick={() => setSection("fees")}><ReceiptText size={20}/><strong>Outstanding fees</strong><span>{data.fees.available && data.fees.outstanding !== null ? money(data.fees.outstanding, data.fees.currency) : "Not available yet"}</span><small>View fees <ArrowRight size={14}/></small></button>
                  <button type="button" onClick={() => setSection("results")}><BookOpen size={20}/><strong>Published results</strong><span>{data.resultsAvailable ? `${data.results.length} examination${data.results.length === 1 ? "" : "s"}` : "Not available yet"}</span><small>View results <ArrowRight size={14}/></small></button>
                  <button type="button" onClick={() => setSection("notices")}><Bell size={20}/><strong>School notices</strong><span>{data.notices.length} published</span><small>View notices <ArrowRight size={14}/></small></button>
                </div>
                {data.notices.length > 0 && <><div className="parent-section-title"><h2>School notices</h2><button type="button" className="parent-overview-link" onClick={() => setSection("notices")}>View all <ArrowRight size={14}/></button></div>
                  {[...data.notices].sort((a,b) => Number(b.pinned) - Number(a.pinned) || (b.publishedAt || "").localeCompare(a.publishedAt || "")).slice(0,2).map((notice,index) => <article className="parent-result parent-notice" key={`${notice.title}-${index}`}><div className="parent-result-heading"><h3>{notice.title}</h3>{notice.pinned && <b>Important</b>}</div><p>{notice.body}</p>{notice.publishedAt && <small>Published {dateLabel(notice.publishedAt)}</small>}</article>)}</>}
              </section>
            ) : section === "fees" ? (
              <section className="parent-content">
                <div className="parent-balance-grid">
                  <article><span>Total billed</span><strong>{data.fees.available && data.fees.totalBilled !== null ? money(data.fees.totalBilled, data.fees.currency) : "Not available yet"}</strong></article>
                  <article><span>Total paid</span><strong>{data.fees.available && data.fees.totalPaid !== null ? money(data.fees.totalPaid, data.fees.currency) : "Not available yet"}</strong></article>
                  <article><span>Outstanding balance</span><strong>{data.fees.available && data.fees.outstanding !== null ? money(data.fees.outstanding, data.fees.currency) : "Not available yet"}</strong></article>
                </div>
                {data.fees.available && data.fees.outstanding !== null && data.fees.outstanding > 0 && (
                  <form className="parent-pay-form" onSubmit={handleParentFeePayment}>
                    <div><strong>Pay school fees online</strong><small>You can pay part or all of the outstanding balance using the school's connected PayChangu account.</small></div>
                    <label htmlFor="parent-fee-amount">Amount to pay ({data.fees.currency})</label>
                    <input id="parent-fee-amount" type="number" inputMode="numeric" min="1" max={Math.floor(data.fees.outstanding)} step="1" value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} placeholder={`Up to ${Math.floor(data.fees.outstanding)}`} required />
                    <button type="submit" disabled={paymentBusy || !paymentAmount || !Number.isSafeInteger(Number(paymentAmount)) || Number(paymentAmount) <= 0 || Number(paymentAmount) > data.fees.outstanding}>{paymentBusy ? "Preparing secure checkout…" : "Continue to PayChangu"}</button>
                    <small className="parent-pay-note">Your balance changes only after PayChangu confirms the payment.</small>
                  </form>
                )}
                <div className="parent-section-title"><h2>Issued invoices</h2><span>{data.fees.invoices.length} records</span></div>
                {data.fees.invoices.length ? <div className="parent-table">{data.fees.invoices.map((invoice) => <div className="parent-payment" key={invoice.invoiceNumber}><div><strong>{invoice.invoiceNumber}</strong><small>Issued {dateLabel(invoice.issueDate)} · Total {money(invoice.total, invoice.currency)} · Paid {money(invoice.paid, invoice.currency)}{invoice.dueDate ? ` · Due ${dateLabel(invoice.dueDate)}` : ""}</small></div><b>{money(invoice.outstanding, invoice.currency)} due</b></div>)}</div> : <div className="parent-empty">{data.fees.available ? "No issued invoices have been recorded for this student yet." : "Fee records are not available in this school workspace yet. Please contact the school office."}</div>}
                <div className="parent-section-title"><h2>Payment history</h2><span>{data.fees.payments.length} records</span></div>
                {data.fees.payments.length ? <div className="parent-table">{data.fees.payments.map((payment, index) => <div className="parent-payment" key={payment.reference || `${payment.date}-${index}`}><div><strong>{payment.description || "School fee payment"}</strong><small>{dateLabel(payment.date)}{payment.reference ? ` · ${payment.reference}` : ""}</small></div><b>{money(payment.amount, data.fees.currency)}</b></div>)}</div> : <div className="parent-empty">{data.fees.available ? "No payment records have been published for this student yet." : "Fee records are not available in this school workspace yet. Please contact the school office."}</div>}
              </section>
            ) : section === "results" ? (
              <section className="parent-content">
                <div className="parent-section-title"><h2>Published examination results</h2><span>{data.results.length} examinations</span></div>
                {data.results.length ? data.results.map((result, index) => <article className="parent-result" key={`${result.examination}-${index}`}><div className="parent-result-heading"><div><h3>{result.examination}</h3><small>{result.academicYear || "Academic year not specified"}</small></div>{result.publishedAt && <small>Published {dateLabel(result.publishedAt)}</small>}</div><div className="parent-result-subjects">{result.subjects.map((subject) => <div key={subject.subject}><strong>{subject.subject}</strong><span>{subject.score === null ? "—" : `${subject.score}%`}</span><b>{subject.grade || "—"}</b>{subject.remark && <small>{subject.remark}</small>}</div>)}</div></article>) : <div className="parent-empty">{data.resultsAvailable ? "There are no published examination results for this student yet." : "Examination results are not available in this school workspace yet. Please contact the school office."}</div>}
              </section>
            ) : (
              <section className="parent-content">
                <div className="parent-section-title"><h2>School notices</h2><span>{data.notices.length} published</span></div>
                {data.notices.length ? data.notices.map((notice, index) => <article className="parent-result parent-notice" key={`${notice.title}-${index}`}>
                  <div className="parent-result-heading"><div><h3>{notice.title}</h3><small>{notice.category.replaceAll("_", " ")}</small></div>{notice.pinned && <b>Important</b>}</div>
                  <p>{notice.body}</p>
                  {notice.publishedAt && <small>Published {dateLabel(notice.publishedAt)}</small>}
                </article>) : <div className="parent-empty">There are no published notices for parents at the moment.</div>}
              </section>
            )}
            <p className="parent-help">For corrections or questions about these records, please contact the school office.</p>
          </div>
        )}
      </section>
      <footer className="parent-footer">Powered by EduManager <span>·</span> Secure parent access</footer>
    </main>
  );
}
