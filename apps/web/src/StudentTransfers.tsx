import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeftRight, CheckCircle2, Copy, ShieldCheck } from "lucide-react";
import { supabase } from "./supabase";
import { Select } from "./SearchableSelect";

type TransferSummary = {
  student_id_number: string;
  student_name: string;
  source_school_name: string;
  transfer_status: string;
};
type DestinationClass = {
  id: string;
  name: string;
  stream: string | null;
  academic_year_id: string;
};
type DestinationYear = { id: string; name: string; status: string };
type HandoverResult = {
  transfer_status: string;
  destination_student_id: string;
  destination_student_id_number: string;
  destination_admission_number: string;
  academic_records_count: number;
  attendance_records_count: number;
  guardian_count: number;
};
type HandoverDetails = {
  destinationStudentId?: string;
  destinationStudentIdNumber?: string;
  destinationAdmissionNumber?: string;
  academicHistory?: {
    sourceSchool?: string;
    assessments?: Array<{ assessment: string; assessmentDate: string; academicYear: string; subject: string; marks: number | null; totalMarks: number; grade: string | null; scoreStatus: string }>;
    attendance?: Array<{ date: string; status: string; class: string; stream: string | null }>;
    enrolments?: Array<{ class: string; stream: string | null; academicYear: string; startDate: string; endDate: string | null; status: string }>;
  };
};

export default function StudentTransfers({ schoolId, canManage, onUpdated, onOpenStudent }: { schoolId: string; canManage: boolean; onUpdated: () => void; onOpenStudent: (studentId: string) => void }) {
  const [schoolNumber, setSchoolNumber] = useState("");
  const [studentId, setStudentId] = useState("");
  const [destinationSchool, setDestinationSchool] = useState("");
  const [transferCode, setTransferCode] = useState("");
  const [generatedCode, setGeneratedCode] = useState("");
  const [summary, setSummary] = useState<TransferSummary | null>(null);
  const [destinationClasses, setDestinationClasses] = useState<DestinationClass[]>([]);
  const [destinationYears, setDestinationYears] = useState<DestinationYear[]>([]);
  const [selectedClassId, setSelectedClassId] = useState("");
  const [handoverResult, setHandoverResult] = useState<HandoverResult | null>(null);
  const [handoverDetails, setHandoverDetails] = useState<HandoverDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmDecline, setConfirmDecline] = useState(false);
  const [referenceCopyState, setReferenceCopyState] = useState<"idle" | "copied" | "unavailable">("idle");
  const activeSchoolIdRef = useRef(schoolId);
  activeSchoolIdRef.current = schoolId;

  useEffect(() => {
    setSchoolNumber(""); setStudentId(""); setDestinationSchool(""); setTransferCode(""); setGeneratedCode("");
    setSummary(null); setDestinationClasses([]); setDestinationYears([]); setSelectedClassId("");
    setHandoverResult(null); setHandoverDetails(null); setBusy(false); setMessage(""); setError("");
    setConfirmDecline(false); setReferenceCopyState("idle");
  }, [schoolId]);

  async function copyTransferReference() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(generatedCode);
      setReferenceCopyState("copied");
    } catch {
      setReferenceCopyState("unavailable");
    }
  }

  useEffect(() => {
    let active = true;
    async function load() {
      if (!supabase) return;
      const [{ data: school }, { data: years }, { data: classes }] = await Promise.all([
        supabase.from("schools").select("school_number").eq("id", schoolId).maybeSingle(),
        supabase.from("academic_years").select("id,name,status").eq("school_id", schoolId).in("status", ["active", "planned"]).order("starts_on", { ascending: false }),
        supabase.from("school_classes").select("id,name,stream,academic_year_id").eq("school_id", schoolId).eq("status", "active").order("name"),
      ]);
      if (!active) return;
      if (school?.school_number) setSchoolNumber(String(school.school_number));
      const validYears = (years ?? []) as DestinationYear[];
      const yearIds = new Set(validYears.map(year => year.id));
      setDestinationYears(validYears);
      setDestinationClasses(((classes ?? []) as DestinationClass[]).filter(item => yearIds.has(item.academic_year_id)));
    }
    void load();
    return () => { active = false; };
  }, [schoolId]);

  async function initiate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !canManage) return;
    const requestSchoolId = schoolId;
    setBusy(true); setError(""); setMessage(""); setGeneratedCode(""); setReferenceCopyState("idle");
    try {
      const { data, error: rpcError } = await supabase.rpc("initiate_student_transfer", {
        p_student_id_number: studentId.trim(),
        p_destination_school_number: destinationSchool.trim(),
      });
      if (activeSchoolIdRef.current !== requestSchoolId) return;
      if (rpcError) { setError(rpcError.message); return; }
      const row = Array.isArray(data) ? data[0] : data;
      if (!row?.transfer_code) { setError("EduManager did not return a transfer reference. Please try again."); return; }
      setGeneratedCode(String(row.transfer_code));
      setMessage("Transfer request created. Share this reference securely with the receiving school administrator. It expires in 14 days.");
    } catch (cause) {
      if (activeSchoolIdRef.current === requestSchoolId) setError(cause instanceof Error ? cause.message : "The transfer request could not be created. Check your connection and try again.");
    } finally {
      if (activeSchoolIdRef.current === requestSchoolId) setBusy(false);
    }
  }

  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !canManage) return;
    const requestSchoolId = schoolId;
    const requestCode = transferCode.trim();
    setBusy(true); setError(""); setMessage(""); setSummary(null); setHandoverResult(null); setHandoverDetails(null); setConfirmDecline(false);
    try {
      const { data, error: rpcError } = await supabase.rpc("accept_student_transfer", { p_transfer_code: requestCode });
      if (activeSchoolIdRef.current !== requestSchoolId) return;
      if (rpcError) { setError(rpcError.message); return; }
      const row = Array.isArray(data) ? data[0] : data;
      if (row?.transfer_status === "expired") {
        setError("This transfer reference has expired. Ask the source school to create a new reference.");
        return;
      }
      if (!row?.student_id_number) { setError("The transfer could not be verified. Please check the reference and try again."); return; }
      setSummary(row as TransferSummary);
      let handoverDetailsUnavailable = false;
      if (row.transfer_status === "completed") {
        const { data: details, error: detailsError } = await supabase.rpc("get_student_transfer_handover", { p_transfer_code: requestCode });
        if (activeSchoolIdRef.current !== requestSchoolId) return;
        if (detailsError) {
          handoverDetailsUnavailable = true;
        } else if (details && typeof details === "object") {
          const record = details as HandoverDetails;
          setHandoverDetails(record);
          setHandoverResult({
            transfer_status: "completed",
            destination_student_id: record.destinationStudentId ?? "",
            destination_student_id_number: record.destinationStudentIdNumber ?? "",
            destination_admission_number: record.destinationAdmissionNumber ?? "",
            academic_records_count: record.academicHistory?.assessments?.length ?? 0,
            attendance_records_count: record.academicHistory?.attendance?.length ?? 0,
            guardian_count: Array.isArray((record as { guardians?: unknown[] }).guardians) ? (record as { guardians: unknown[] }).guardians.length : 0,
          });
        }
        onUpdated();
      }
      setMessage(row.transfer_status === "completed"
        ? handoverDetailsUnavailable
          ? "This transfer is already complete, but its academic history could not be loaded. Refresh the page and try again."
          : "This transfer has already been handed over. The destination student and academic history are shown below."
        : "Transfer accepted. Select the destination class below to complete the records handover.");
    } catch (cause) {
      if (activeSchoolIdRef.current === requestSchoolId) setError(cause instanceof Error ? cause.message : "The transfer could not be verified. Check your connection and try again.");
    } finally {
      if (activeSchoolIdRef.current === requestSchoolId) setBusy(false);
    }
  }

  async function completeHandover() {
    if (!supabase || !canManage || !summary || !selectedClassId) return;
    const destinationClass = destinationClasses.find(item => item.id === selectedClassId);
    if (!destinationClass) { setError("Select a valid destination class."); return; }
    const requestSchoolId = schoolId;
    const requestCode = transferCode.trim();
    setBusy(true); setError(""); setMessage("");
    try {
      const { data, error: rpcError } = await supabase.rpc("complete_student_transfer", {
        p_transfer_code: requestCode,
        p_destination_class_id: destinationClass.id,
        p_destination_academic_year_id: destinationClass.academic_year_id,
      });
      if (activeSchoolIdRef.current !== requestSchoolId) return;
      if (rpcError) { setError(rpcError.message); return; }
      const row = (Array.isArray(data) ? data[0] : data) as HandoverResult | null;
      if (!row?.destination_student_id_number) {
        setError("The handover did not return the new destination student record. Please refresh and check the transfer status.");
        return;
      }
      setHandoverResult(row);
      const { data: details, error: detailsError } = await supabase.rpc("get_student_transfer_handover", { p_transfer_code: requestCode });
      if (activeSchoolIdRef.current !== requestSchoolId) return;
      if (detailsError) {
        onUpdated();
        setMessage("Records handover completed. The student has a new record and enrolment, but the academic history summary could not be loaded. Refresh to try again.");
        return;
      }
      if (details && typeof details === "object") {
        const record = details as HandoverDetails;
        setHandoverDetails(record);
        setHandoverResult(previous => previous ? {
          ...previous,
          destination_student_id: record.destinationStudentId ?? previous.destination_student_id,
          destination_student_id_number: record.destinationStudentIdNumber ?? previous.destination_student_id_number,
          destination_admission_number: record.destinationAdmissionNumber ?? previous.destination_admission_number,
        } : previous);
      }
      onUpdated();
      setMessage("Records handover completed. The student now has a new record and enrolment in this school.");
    } catch (cause) {
      if (activeSchoolIdRef.current === requestSchoolId) setError(cause instanceof Error ? cause.message : "The records handover could not be completed. Check the transfer status before retrying.");
    } finally {
      if (activeSchoolIdRef.current === requestSchoolId) setBusy(false);
    }
  }

  async function decline() {
    if (!supabase || !canManage || !transferCode.trim()) return;
    const requestSchoolId = schoolId;
    setBusy(true); setError(""); setMessage("");
    try {
      const { error: rpcError } = await supabase.rpc("decline_student_transfer", { p_transfer_code: transferCode.trim() });
      if (activeSchoolIdRef.current !== requestSchoolId) return;
      if (rpcError) { setError(rpcError.message); return; }
      setMessage("Transfer request declined.");
      setConfirmDecline(false);
      setSummary(null);
      setHandoverResult(null);
      setHandoverDetails(null);
    } catch (cause) {
      if (activeSchoolIdRef.current === requestSchoolId) setError(cause instanceof Error ? cause.message : "The transfer could not be declined. Check your connection and try again.");
    } finally {
      if (activeSchoolIdRef.current === requestSchoolId) setBusy(false);
    }
  }

  return <section className="workspace-card" style={{ maxWidth: 900 }}>
    <div className="workspace-card-heading"><div><h2><ArrowLeftRight size={19} style={{ verticalAlign: "middle", marginRight: 8 }} />Student transfers</h2><p>Verify student identity, accept the transfer, then securely hand over the academic record and create a new enrolment.</p></div><ShieldCheck size={22} /></div>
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
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span role="status" aria-live="polite" style={{ fontSize: 12 }}>{referenceCopyState === "copied" ? "Copied to clipboard" : referenceCopyState === "unavailable" ? "Copy unavailable — select the reference to copy it." : ""}</span>
        <button type="button" className="workspace-secondary" onClick={() => void copyTransferReference()}><Copy size={15} /> {referenceCopyState === "copied" ? "Copy again" : "Copy reference"}</button>
      </div>
    </div>}
    <div className="workspace-form-section" style={{ marginTop: 28 }}><strong>Verify an incoming transfer</strong><span>The receiving school administrator enters the reference supplied by the student's current school.</span></div>
    <form onSubmit={accept} className="workspace-transfer-form">
      <label>Transfer reference<input value={transferCode} onChange={(event) => { setTransferCode(event.target.value.toUpperCase()); setSummary(null); setHandoverResult(null); setConfirmDecline(false); }} placeholder="e.g. TR-XXXXXXXXXX" required disabled={!canManage || busy} /></label>
      <div className="workspace-transfer-actions">
        <button className="workspace-primary" type="submit" disabled={!canManage || busy}>{busy ? "Verifying…" : "Verify / accept transfer"}</button>
        {!confirmDecline ? <button className="workspace-secondary" type="button" onClick={() => setConfirmDecline(true)} disabled={!canManage || busy || !transferCode.trim()}>Decline request</button> : <><span role="alert" style={{ alignSelf: "center", fontSize: 12 }}>Are you sure you want to decline this transfer?</span><button className="workspace-secondary" type="button" onClick={() => setConfirmDecline(false)} disabled={busy}>Keep request</button><button className="workspace-primary" type="button" onClick={() => void decline()} disabled={!canManage || busy || !transferCode.trim()}>{busy ? "Declining…" : "Confirm decline"}</button></>}
      </div>
    </form>
    {summary && <div className="workspace-onboarding-panel" style={{ marginTop: 18 }}>
      <CheckCircle2 size={22} /><h3>Student identity verified</h3>
      <p><strong>{summary.student_name}</strong></p>
      <p>Permanent ID at previous school: <strong>{summary.student_id_number}</strong></p>
      <p>Previous school: {summary.source_school_name}</p>
      <p>Status: {summary.transfer_status}</p>
      {!handoverResult && <>
        <div className="workspace-form-section"><strong>Complete records handover</strong><span>Choose the class where the student will be enrolled in this school.</span></div>
        <label>Destination class
          <Select value={selectedClassId} onChange={event => setSelectedClassId(event.target.value)} disabled={!canManage || busy || destinationClasses.length === 0}>
            <option value="">Select class</option>
            {destinationClasses.map(item => {
              const year = destinationYears.find(candidate => candidate.id === item.academic_year_id);
              return <option key={item.id} value={item.id}>{item.name}{item.stream ? ` — ${item.stream}` : ""}{year ? ` (${year.name})` : ""}</option>;
            })}
          </Select>
        </label>
        {destinationClasses.length === 0 && <p>No active classes in an active or planned academic year are configured for this school yet.</p>}
        <p>Published academic results and submitted attendance are preserved as read-only history; guardian details are copied. Parent portal credentials and messaging consent must be set up again by this school.</p>
        <p><strong>Financial records stay with the previous school.</strong> Outstanding balances, invoices, receipts and payment history will not be moved.</p>
        <button className="workspace-primary" type="button" onClick={() => void completeHandover()} disabled={!canManage || busy || !selectedClassId || summary.transfer_status !== "accepted"}>{busy ? "Handing over records…" : "Complete records handover"}</button>
      </>}
      {handoverResult && <div className="workspace-notice" role="status">
        <h3>Handover complete</h3>
        <p>New student ID: <strong>{handoverResult.destination_student_id_number}</strong></p>
        <p>New admission number: <strong>{handoverResult.destination_admission_number}</strong></p>
        <p>Academic results preserved (read-only): {handoverResult.academic_records_count}</p>
        <p>Attendance history preserved (read-only): {handoverResult.attendance_records_count}</p>
        <p>Guardian links created: {handoverResult.guardian_count}</p>
        <p>The previous school's financial records remain there.</p>
         {handoverResult.destination_student_id && <button className="workspace-secondary" type="button" onClick={() => onOpenStudent(handoverResult.destination_student_id)}>Open transferred student profile</button>}
        {handoverDetails?.academicHistory?.sourceSchool && <p>Academic record supplied by: <strong>{handoverDetails.academicHistory.sourceSchool}</strong></p>}
        {!!handoverDetails?.academicHistory?.assessments?.length && <>
          <h4>Published academic results</h4>
          <div style={{ overflowX: "auto" }}><table><thead><tr><th>Assessment</th><th>Date</th><th>Subject</th><th>Score</th><th>Grade</th></tr></thead><tbody>
            {handoverDetails.academicHistory.assessments.map((item, index) => <tr key={index}><td>{item.assessment}</td><td>{item.assessmentDate}</td><td>{item.subject}</td><td>{item.scoreStatus === "scored" ? `${item.marks ?? "—"} / ${item.totalMarks}` : item.scoreStatus}</td><td>{item.grade ?? "—"}</td></tr>)}
          </tbody></table></div>
        </>}
        {!!handoverDetails?.academicHistory?.attendance?.length && <>
          <h4>Submitted attendance history</h4>
          <p>{handoverDetails.academicHistory.attendance.length} attendance records preserved from the previous school.</p>
        </>}
        {!!handoverDetails?.academicHistory?.enrolments?.length && <>
          <h4>Previous enrolments</h4>
          <ul>{handoverDetails.academicHistory.enrolments.map((item, index) => <li key={index}>{item.class}{item.stream ? ` — ${item.stream}` : ""}, {item.academicYear} ({item.status})</li>)}</ul>
        </>}
      </div>}
    </div>}
    <p className="workspace-setup-help" style={{ marginTop: 20 }}>Privacy and finance: only an authorised administrator at the receiving school can complete handover. The previous school retains its original student record and all fee records. The receiving school gets a new student ID, a new enrolment, copied guardian details, and a read-only snapshot of published academic results and submitted attendance.</p>
  </section>;
}
