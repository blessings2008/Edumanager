import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays, Check, CheckCheck, ClipboardCheck, LoaderCircle, RefreshCw, Save, Users } from "lucide-react";
import { supabase } from "./supabase";
import "./attendance.css";

type SchoolClass = { id: string; name: string; stream: string | null; status: string; academic_year_id?: string };
type AcademicYear = { id: string; name: string; status: string };
type AttendanceStatus = "present" | "absent" | "late" | "excused";
type AttendanceRow = {
  session_id: string | null;
  session_status: "draft" | "submitted" | null;
  attendance_date: string;
  student_id: string;
  student_id_number: string;
  admission_number: string;
  first_name: string;
  last_name: string;
  other_names: string | null;
  record_id: string | null;
  attendance_status: AttendanceStatus | null;
  remarks: string | null;
  updated_at: string | null;
};
const statuses: { value: AttendanceStatus; label: string }[] = [
  { value: "present", label: "Present" },
  { value: "absent", label: "Absent" },
  { value: "late", label: "Late" },
  { value: "excused", label: "Excused" },
];
function localDate() {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
}
function studentName(row: AttendanceRow) {
  return [row.first_name, row.other_names, row.last_name].filter(Boolean).join(" ");
}
function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Attendance could not be saved. Please try again.";
}

export default function Attendance({ schoolId, classes, years, canWrite }: {
  schoolId: string; classes: SchoolClass[]; years: AcademicYear[]; canWrite: boolean;
}) {
  const activeYear = years.find(year => year.status === "active");
  const activeClasses = useMemo(() => classes.filter(item => item.status === "active" && item.academic_year_id === activeYear?.id), [classes, activeYear?.id]);
  const [classId, setClassId] = useState("");
  const [attendanceDate, setAttendanceDate] = useState(localDate);
  const [rows, setRows] = useState<AttendanceRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!activeClasses.length) { setClassId(""); return; }
    if (!activeClasses.some(item => item.id === classId)) setClassId(activeClasses[0].id);
  }, [activeClasses, classId]);

  const load = useCallback(async () => {
    if (!supabase || !schoolId || !classId || !attendanceDate) { setRows([]); return; }
    setLoading(true); setError(""); setNotice("");
    const { data, error: rpcError } = await supabase.rpc("get_student_attendance_register", {
      p_school_id: schoolId, p_class_id: classId, p_attendance_date: attendanceDate,
    });
    if (rpcError) {
      setRows([]);
      setError(rpcError.message || "Could not load this class register.");
    } else {
      setRows(Array.isArray(data) ? data as AttendanceRow[] : []);
    }
    setLoading(false);
  }, [schoolId, classId, attendanceDate, revision]);

  useEffect(() => { void load(); }, [load]);

  const counts = useMemo(() => ({
    present: rows.filter(row => row.attendance_status === "present").length,
    absent: rows.filter(row => row.attendance_status === "absent").length,
    late: rows.filter(row => row.attendance_status === "late").length,
    excused: rows.filter(row => row.attendance_status === "excused").length,
    unmarked: rows.filter(row => !row.attendance_status).length,
  }), [rows]);
  const sessionStatus = rows.find(row => row.session_status)?.session_status ?? null;

  const updateRow = (studentId: string, patch: Partial<AttendanceRow>) => {
    setRows(current => current.map(row => row.student_id === studentId ? { ...row, ...patch } : row));
  };
  const markAll = (status: AttendanceStatus) => {
    setRows(current => current.map(row => ({ ...row, attendance_status: status })));
  };
  const save = async (submit: boolean) => {
    if (!supabase || !canWrite || !classId || !rows.length) return;
    if (rows.some(row => !row.attendance_status)) {
      setError("Mark every student before saving the register.");
      return;
    }
    setSaving(true); setError(""); setNotice("");
    const { data, error: rpcError } = await supabase.rpc("save_student_attendance_register", {
      p_school_id: schoolId,
      p_class_id: classId,
      p_attendance_date: attendanceDate,
      p_submit: submit,
      p_records: rows.map(row => ({
        student_id: row.student_id,
        status: row.attendance_status,
        remarks: row.remarks?.trim() || null,
      })),
    });
    if (rpcError) {
      setError(rpcError.message || "Attendance could not be saved.");
    } else {
      setNotice(submit ? "Attendance submitted successfully." : "Attendance draft saved.");
      setRevision(value => value + 1);
    }
    setSaving(false);
  };

  return <section className="attendance-module">
    <div className="attendance-toolbar">
      <div className="attendance-filters">
        <label>Academic year<span>{activeYear?.name ?? "No active academic year"}</span></label>
        <label>Class<select value={classId} onChange={event => setClassId(event.target.value)} disabled={!activeClasses.length}>
          {activeClasses.map(item => <option key={item.id} value={item.id}>{item.name}{item.stream ? ` · ${item.stream}` : ""}</option>)}
        </select></label>
        <label>Date<span className="attendance-date-input"><CalendarDays size={15} /><input type="date" value={attendanceDate} onChange={event => setAttendanceDate(event.target.value)} /></span></label>
      </div>
      <button className="attendance-refresh" onClick={() => void load()} disabled={loading}><RefreshCw size={15} /> Refresh</button>
    </div>

    {notice && <div className="attendance-message success" role="status">{notice}</div>}
    {error && <div className="attendance-message error" role="alert">{error}</div>}

    {!activeYear || !activeClasses.length ? <div className="attendance-empty"><ClipboardCheck size={28} /><strong>No active class available</strong><span>Create an active academic year and class before taking attendance.</span></div> : loading ? <div className="attendance-loading"><LoaderCircle size={19} /> Loading class register…</div> : !rows.length ? <div className="attendance-empty"><Users size={28} /><strong>No students enrolled in this class</strong><span>Only active students with an enrolment covering the selected date appear here.</span></div> : <>
      <div className="attendance-stats">
        <article><strong>{rows.length}</strong><span>Students</span></article>
        <article className="present"><strong>{counts.present}</strong><span>Present</span></article>
        <article className="absent"><strong>{counts.absent}</strong><span>Absent</span></article>
        <article className="late"><strong>{counts.late}</strong><span>Late</span></article>
        <article className="unmarked"><strong>{counts.unmarked}</strong><span>Unmarked</span></article>
      </div>
      <div className="attendance-register-heading">
        <div><h2>Class register</h2><p>{rows.length} enrolled students · {sessionStatus === "submitted" ? "Previously submitted" : sessionStatus === "draft" ? "Draft in progress" : "Not yet marked"}</p></div>
        {canWrite && <div className="attendance-bulk-actions"><button onClick={() => markAll("present")}>Mark all present</button><button onClick={() => markAll("absent")}>Mark all absent</button></div>}
      </div>
      <div className="attendance-table-wrap"><table className="attendance-table">
        <thead><tr><th>STUDENT</th><th>ADMISSION NO.</th><th>ATTENDANCE</th><th>REMARKS</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.student_id}>
          <td><strong>{studentName(row)}</strong><small>{row.student_id_number}</small></td>
          <td>{row.admission_number}</td>
          <td><div className="attendance-status-options">{statuses.map(status => <button key={status.value} type="button" disabled={!canWrite} className={row.attendance_status === status.value ? `selected ${status.value}` : ""} onClick={() => updateRow(row.student_id, { attendance_status: status.value })}>{status.label}</button>)}</div></td>
          <td><input className="attendance-remarks" value={row.remarks ?? ""} disabled={!canWrite} maxLength={500} placeholder="Optional note" onChange={event => updateRow(row.student_id, { remarks: event.target.value })} /></td>
        </tr>)}</tbody>
      </table></div>
      {canWrite && <div className="attendance-save-row">
        <span>{counts.unmarked ? `${counts.unmarked} student(s) still need a status` : "All students have been marked"}</span>
        <div><button className="attendance-save-draft" disabled={saving || counts.unmarked > 0} onClick={() => void save(false)}><Save size={15} /> Save draft</button><button className="attendance-submit" disabled={saving || counts.unmarked > 0} onClick={() => void save(true)}><CheckCheck size={15} /> {saving ? "Saving…" : "Submit attendance"}</button></div>
      </div>}
    </>}
  </section>;
}
