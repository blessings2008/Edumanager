import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeftRight, CheckCircle2, Copy, ShieldCheck } from "lucide-react";
import { supabase } from "./supabase";

type TransferSummary = {
  student_id_number: string;
  student_name: string;
  source_school_name: string;
  transfer_status: string;
};

export default function StudentTransfers({ schoolId, canManage }: { schoolId: string; canManage: boolean }) {
  const [schoolNumber, setSchoolNumber] = useState("");
  const [studentId, setStudentId] = useState("");
  const [destinationSchool, setDestinationSchool] = useState("");
  const [transferCode, setTransferCode] = useState("");
  const [generatedCode, setGeneratedCode] = useState("");
  const [summary, setSummary] = useState<TransferSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    async function loadSchoolNumber() {
      if (!supabase) return;
      const { data } = await supabase.from("schools").select("school_number").eq("id", schoolId).maybeSingle();
      if (active && data?.school_number) setSchoolNumber(String(data.school_number));
    }
    void loadSchoolNumber();
    return () => { active = false; };
  }, [schoolId]);

  async function initiate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !canManage) return;
    setBusy(true); setError(""); setMessage(""); setGeneratedCode("");
    const { data, error: rpcError } = await supabase.rpc("initiate_student_transfer", {
      p_student_id_number: studentId.trim(),
      p_destination_school_number: destinationSchool.trim(),
    });
    setBusy(false);
    if (rpcError) { setError(rpcError.message); return; }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row?.transfer_code) { setError("EduManager did not return a transfer reference. Please try again."); return; }
    setGeneratedCode(String(row.transfer_code));
    setMessage("Transfer request created. Share this reference securely with the receiving school administrator. It expires in 14 days.");
  }

  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !canManage) return;
    setBusy(true); setError(""); setMessage(""); setSummary(null);
    const { data, error: rpcError } = await supabase.rpc("accept_student_transfer", { p_transfer_code: transferCode.trim() });
    setBusy(false);
    if (rpcError) { setError(rpcError.message); return; }
    const row = Array.isArray(data) ? data[0] : data;
    if (row?.transfer_status === "expired") {
      setError("This transfer reference has expired. Ask the source school to create a new reference.");
      return;
    }
    if (!row?.student_id_number) { setError("The transfer could not be verified. Please check the reference and try again."); return; }
    setSummary(row as TransferSummary);
    setMessage("Transfer reference verified. This confirms the student's identity and the receiving school's consent; enrolment and records handover remain separate steps.");
  }

  async function decline() {
    if (!supabase || !canManage || !transferCode.trim()) return;
    setBusy(true); setError(""); setMessage("");
    const { error: rpcError } = await supabase.rpc("decline_student_transfer", { p_transfer_code: transferCode.trim() });
    setBusy(false);
    if (rpcError) { setError(rpcError.message); return; }
    setMessage("Transfer request declined.");
    setSummary(null);
  }

  return <section className="workspace-card" style={{ maxWidth: 900 }}>
    <div className="workspace-card-heading"><div><h2><ArrowLeftRight size={19} style={{ verticalAlign: "middle", marginRight: 8 }} />Student transfers</h2><p>Verify student identity between schools using a secure, expiring reference. Acceptance confirms consent; it does not move the student's enrolment.</p></div><ShieldCheck size={22} /></div>
    {!canManage && <div className="workspace-form-error">Only school owners and administrators can manage student transfers.</div>}
    {message && <div className="workspace-notice" role="status">{message}</div>}
    {error && <div className="workspace-form-error" role="alert">{error}</div>}
    <div className="workspace-notice workspace-notice-text">Your school number: <strong>{schoolNumber || "Loading…"}</strong>. Share this number with other EduManager schools when they need to identify your school.</div>
    <div className="workspace-form-section"><strong>Send a transfer request</strong><span>Use the student's permanent ID and the receiving school's EduManager school number.</span></div>
    <form onSubmit={initiate} className="workspace-transfer-form">
      <label>Permanent student ID<input value={studentId} onChange={(event) => setStudentId(event.target.value)} placeholder="e.g. P/001/001" required disabled={!canManage || busy} /></label>
      <label>Receiving school number<input value={destinationSchool} onChange={(event) => setDestinationSchool(event.target.value)} placeholder="e.g. 002" required disabled={!canManage || busy} /></label>
      <button className="workspace-primary" type="submit" disabled={!canManage || busy}>{busy ? "Creating…" : "Create transfer reference"}</button>
    </form>
    {generatedCode && <div className="workspace-notice" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
      <strong style={{ fontSize: 18, letterSpacing: 1 }}>{generatedCode}</strong>
      <button type="button" className="workspace-secondary" onClick={() => { void navigator.clipboard?.writeText(generatedCode); }}> <Copy size={15} /> Copy reference</button>
    </div>}
    <div className="workspace-form-section" style={{ marginTop: 28 }}><strong>Verify an incoming transfer</strong><span>The receiving school administrator enters the reference supplied by the student's current school.</span></div>
    <form onSubmit={accept} className="workspace-transfer-form">
      <label>Transfer reference<input value={transferCode} onChange={(event) => setTransferCode(event.target.value.toUpperCase())} placeholder="e.g. TR-XXXXXXXXXX" required disabled={!canManage || busy} /></label>
      <div className="workspace-transfer-actions">
        <button className="workspace-primary" type="submit" disabled={!canManage || busy}>{busy ? "Verifying…" : "Verify transfer reference"}</button>
        <button className="workspace-secondary" type="button" onClick={() => void decline()} disabled={!canManage || busy || !transferCode.trim()}>Decline request</button>
      </div>
    </form>
    {summary && <div className="workspace-onboarding-panel" style={{ marginTop: 18 }}>
      <CheckCircle2 size={22} /><h3>Student identity verified</h3>
      <p><strong>{summary.student_name}</strong></p>
      <p>Permanent ID: <strong>{summary.student_id_number}</strong></p>
      <p>Previous school: {summary.source_school_name}</p>
      <p>Status: {summary.transfer_status}</p>
    </div>}
    <p className="workspace-setup-help" style={{ marginTop: 20 }}>Privacy note: accepting confirms the student's identity and transfer request only. It does not automatically expose the previous school's full academic, guardian or financial records; those require a separate authorised records handover.</p>
  </section>;
}
