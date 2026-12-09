import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, CheckCheck, ClipboardCheck, FileBarChart, LoaderCircle, RefreshCw, Save, Users } from "lucide-react";
import { supabase } from "./supabase";
import {
  cacheAttendanceRegister, getPendingAttendanceSyncs, queueAttendanceSync,
  readCachedAttendanceRegister, removePendingAttendanceSync,
} from "./attendance-offline";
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
type AttendanceReportRow = {
  attendance_date: string;
  session_status: "draft" | "submitted";
  total_students: number;
  present_count: number;
  absent_count: number;
  late_count: number;
  excused_count: number;
  last_updated: string | null;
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
function monthStart() {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), "01"].join("-");
}
function studentName(row: AttendanceRow) {
  return [row.first_name, row.other_names, row.last_name].filter(Boolean).join(" ");
}
function displayDate(value: string) {
  return new Date(`${value}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
export default function Attendance({ schoolId, classes, years, canWrite }: {
  schoolId: string; classes: SchoolClass[]; years: AcademicYear[]; canWrite: boolean;
}) {
  const activeYear = years.find(year => year.status === "active");
  const activeClasses = useMemo(() => classes.filter(item => item.status === "active" && item.academic_year_id === activeYear?.id), [classes, activeYear?.id]);
  const [tab, setTab] = useState<"register" | "reports">("register");
  const [classId, setClassId] = useState("");
  const [attendanceDate, setAttendanceDate] = useState(localDate);
  const [fromDate, setFromDate] = useState(monthStart);
  const [toDate, setToDate] = useState(localDate);
  const [rows, setRows] = useState<AttendanceRow[]>([]);
  const [reportRows, setReportRows] = useState<AttendanceReportRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [reportLoading, setReportLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [isOnline, setIsOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState("");
  const [reportError, setReportError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const requestSequence = useRef(0);
  const reportRequestSequence = useRef(0);

  useEffect(() => {
    if (!activeClasses.length) { setClassId(""); return; }
    if (!activeClasses.some(item => item.id === classId)) setClassId(activeClasses[0].id);
  }, [activeClasses, classId]);

  const load = useCallback(async () => {
    const requestId = ++requestSequence.current;
    if (!supabase || !schoolId || !classId || !attendanceDate) { setRows([]); setLoading(false); return; }
    setLoading(true); setError("");
    if (!navigator.onLine) {
      try {
        const cached = await readCachedAttendanceRegister(schoolId, classId, attendanceDate);
        if (requestId !== requestSequence.current) return;
        if (cached) {
          const pending = await getPendingAttendanceSyncs(schoolId);
          const local = pending.find(item => item.classId === classId && item.attendanceDate === attendanceDate);
          setPendingSyncCount(pending.length);
          setRows(local ? cached.map(row => {
            const saved = local.records.find(record => record.student_id === row.student_id);
            return saved ? { ...row, attendance_status: saved.status, remarks: saved.remarks } : row;
          }) as AttendanceRow[] : cached as AttendanceRow[]);
        } else { setRows([]); setError("This class register has not been saved on this device yet. Connect to the internet and open it once before using it offline."); }
      } catch (storageError) {
        setRows([]);
        setError(storageError instanceof Error ? storageError.message : "Offline register storage is unavailable.");
      }
      setLoading(false);
      return;
    }
    const { data, error: rpcError } = await supabase.rpc("get_student_attendance_register", {
      p_school_id: schoolId, p_class_id: classId, p_attendance_date: attendanceDate,
    });
    if (requestId !== requestSequence.current) return;
    if (rpcError) {
      const networkFailure = !navigator.onLine || /failed to fetch|network|timeout|load failed/i.test(rpcError.message);
      if (networkFailure) {
        try {
          const cached = await readCachedAttendanceRegister(schoolId, classId, attendanceDate);
          const pending = await getPendingAttendanceSyncs(schoolId);
          const local = pending.find(item => item.classId === classId && item.attendanceDate === attendanceDate);
          setPendingSyncCount(pending.length);
          if (cached) {
            setRows(local ? cached.map(row => {
              const saved = local.records.find(record => record.student_id === row.student_id);
              return saved ? { ...row, attendance_status: saved.status, remarks: saved.remarks } : row;
            }) as AttendanceRow[] : cached as AttendanceRow[]);
            setNotice("Showing the last saved register from this device. Changes will synchronise when the connection returns.");
          } else {
            setRows([]);
            setError("The connection failed and this register is not available offline on this device.");
          }
        } catch {
          setRows([]);
          setError("The connection failed and the saved offline register could not be opened.");
        }
      } else {
        setRows([]);
        setError(rpcError.message || "Could not load this class register.");
      }
    } else {
      const serverRows = Array.isArray(data) ? data as AttendanceRow[] : [];
      try {
        await cacheAttendanceRegister(schoolId, classId, attendanceDate, serverRows);
        const pending = await getPendingAttendanceSyncs(schoolId);
        const local = pending.find(item => item.classId === classId && item.attendanceDate === attendanceDate);
        const mergedRows = local ? serverRows.map(row => {
          const saved = local.records.find(record => record.student_id === row.student_id);
          return saved ? { ...row, attendance_status: saved.status, remarks: saved.remarks } : row;
        }) : serverRows;
        setRows(mergedRows);
      } catch {
        setRows(serverRows);
      }
    }
    setLoading(false);
  }, [schoolId, classId, attendanceDate, revision]);

  const loadReport = useCallback(async () => {
    const requestId = ++reportRequestSequence.current;
    if (!supabase || !schoolId || !classId || !fromDate || !toDate) { setReportRows([]); setReportLoading(false); return; }
    if (fromDate > toDate) { setReportRows([]); setReportError("The start date must be before the end date."); setReportLoading(false); return; }
    setReportLoading(true); setReportError("");
    const { data, error: rpcError } = await supabase.rpc("get_student_attendance_report", {
      p_school_id: schoolId, p_class_id: classId, p_from_date: fromDate, p_to_date: toDate,
    });
    if (requestId !== reportRequestSequence.current) return;
    if (rpcError) {
      setReportRows([]);
      setReportError(rpcError.message || "Could not load the attendance report.");
    } else {
      setReportRows(Array.isArray(data) ? data as AttendanceReportRow[] : []);
    }
    setReportLoading(false);
  }, [schoolId, classId, fromDate, toDate, revision]);

  useEffect(() => {
    const updateConnection = () => setIsOnline(navigator.onLine);
    window.addEventListener("online", updateConnection);
    window.addEventListener("offline", updateConnection);
    return () => {
      window.removeEventListener("online", updateConnection);
      window.removeEventListener("offline", updateConnection);
    };
  }, []);

  const syncPending = useCallback(async () => {
    if (!supabase || !canWrite || !schoolId || !navigator.onLine || syncing) return;
    setSyncing(true);
    try {
      const pending = await getPendingAttendanceSyncs(schoolId);
      setPendingSyncCount(pending.length);
      for (const item of pending) {
        if (!navigator.onLine) break;
        const { error: syncError } = await supabase.rpc("save_student_attendance_register", {
          p_school_id: item.schoolId,
          p_class_id: item.classId,
          p_attendance_date: item.attendanceDate,
          p_submit: item.submit,
          p_records: item.records,
        });
        if (syncError) {
          if (!navigator.onLine || /failed to fetch|network|timeout|load failed/i.test(syncError.message)) break;
          setError("Some offline attendance is still pending. " + (syncError.message || "Please review the register before retrying."));
          break;
        }
        await removePendingAttendanceSync(item.key);
      }
      const remaining = await getPendingAttendanceSyncs(schoolId);
      setPendingSyncCount(remaining.length);
      if (pending.length > remaining.length) {
        setNotice(remaining.length ? "Some attendance records synchronised. More are still pending." : "All offline attendance has synchronised successfully.");
        setRevision(value => value + 1);
      }
    } catch {
      // Keep queued records for the next connection attempt.
    } finally {
      setSyncing(false);
    }
  }, [schoolId, canWrite, syncing]);

  useEffect(() => { void syncPending(); }, [syncPending, isOnline]);

  useEffect(() => { if (tab === "register") void load(); }, [load, tab]);
  useEffect(() => { if (tab === "reports") void loadReport(); }, [loadReport, tab]);

  const counts = useMemo(() => ({
    present: rows.filter(row => row.attendance_status === "present").length,
    absent: rows.filter(row => row.attendance_status === "absent").length,
    late: rows.filter(row => row.attendance_status === "late").length,
    excused: rows.filter(row => row.attendance_status === "excused").length,
    unmarked: rows.filter(row => !row.attendance_status).length,
  }), [rows]);
  const reportTotals = useMemo(() => reportRows.reduce((total, row) => ({
    sessions: total.sessions + 1,
    students: total.students + Number(row.total_students),
    present: total.present + Number(row.present_count),
    absent: total.absent + Number(row.absent_count),
    late: total.late + Number(row.late_count),
    excused: total.excused + Number(row.excused_count),
  }), { sessions: 0, students: 0, present: 0, absent: 0, late: 0, excused: 0 }), [reportRows]);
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
    const records = rows.map(row => ({
      student_id: row.student_id,
      status: row.attendance_status,
      remarks: row.remarks?.trim() || null,
    }));
    const saveLocally = async () => {
      await queueAttendanceSync({ schoolId, classId, attendanceDate, submit, records });
      const pending = await getPendingAttendanceSyncs(schoolId);
      setPendingSyncCount(pending.length);
      setNotice(submit
        ? "Attendance is saved on this device and will be submitted when the connection returns."
        : "Attendance is saved on this device and will synchronise when the connection returns.");
    };
    if (!navigator.onLine) {
      try { await saveLocally(); }
      catch (storageError) { setError(storageError instanceof Error ? storageError.message : "Attendance could not be saved offline."); }
      setSaving(false);
      return;
    }
    const { error: rpcError } = await supabase.rpc("save_student_attendance_register", {
      p_school_id: schoolId,
      p_class_id: classId,
      p_attendance_date: attendanceDate,
      p_submit: submit,
      p_records: records,
    });
    if (rpcError) {
      const networkFailure = !navigator.onLine || /failed to fetch|network|timeout|load failed/i.test(rpcError.message);
      if (networkFailure) {
        try { await saveLocally(); }
        catch (storageError) { setError(storageError instanceof Error ? storageError.message : "Attendance could not be saved offline."); }
      } else {
        setError(rpcError.message || "Attendance could not be saved.");
      }
    } else {
      setNotice(submit ? "Attendance submitted successfully." : "Attendance draft saved.");
      setRevision(value => value + 1);
    }
    setSaving(false);
  };

  return <section className="attendance-module">
    <div className="attendance-tabs" role="tablist" aria-label="Attendance sections">
      <button type="button" role="tab" aria-selected={tab === "register"} className={tab === "register" ? "active" : ""} onClick={() => setTab("register")}><ClipboardCheck size={15} /> Daily register</button>
      <button type="button" role="tab" aria-selected={tab === "reports"} className={tab === "reports" ? "active" : ""} onClick={() => setTab("reports")}><FileBarChart size={15} /> Reports</button>
    </div>

    <div className="attendance-toolbar">
      <div className="attendance-filters">
        <label>Academic year<span>{activeYear?.name ?? "No active academic year"}</span></label>
        <label>Class<select value={classId} onChange={event => setClassId(event.target.value)} disabled={!activeClasses.length}>
          {activeClasses.map(item => <option key={item.id} value={item.id}>{item.name}{item.stream ? ` · ${item.stream}` : ""}</option>)}
        </select></label>
        {tab === "register" ? <label>Date<span className="attendance-date-input"><CalendarDays size={15} /><input type="date" value={attendanceDate} onChange={event => setAttendanceDate(event.target.value)} /></span></label> : <>
          <label>From<span className="attendance-date-input"><CalendarDays size={15} /><input type="date" value={fromDate} max={toDate} onChange={event => setFromDate(event.target.value)} /></span></label>
          <label>To<span className="attendance-date-input"><CalendarDays size={15} /><input type="date" value={toDate} min={fromDate} onChange={event => setToDate(event.target.value)} /></span></label>
        </>}
      </div>
      <button className="attendance-refresh" onClick={() => void (tab === "register" ? load() : loadReport())} disabled={loading || reportLoading}><RefreshCw size={15} /> Refresh</button>
    </div>

    <div className="attendance-connectivity" role="status">
      <span className={isOnline ? "online" : "offline"}>{isOnline ? "Online" : "Offline"}</span>
      {pendingSyncCount > 0 && <span>{pendingSyncCount} register(s) waiting to sync</span>}
      {syncing && <span>Synchronising…</span>}
      {!isOnline && <span>Only registers opened on this device within the last 24 hours are available offline.</span>}
    </div>
    {notice && <div className="attendance-message success" role="status">{notice}</div>}
    {tab === "register" && error && <div className="attendance-message error" role="alert">{error}</div>}
    {tab === "reports" && reportError && <div className="attendance-message error" role="alert">{reportError}</div>}

    {!activeYear || !activeClasses.length ? <div className="attendance-empty"><ClipboardCheck size={28} /><strong>No active class available</strong><span>Create an active academic year and class before taking attendance.</span></div> : tab === "register" ? loading ? <div className="attendance-loading"><LoaderCircle size={19} /> Loading class register…</div> : !rows.length ? <div className="attendance-empty"><Users size={28} /><strong>No students enrolled in this class</strong><span>Only active students with an enrolment covering the selected date appear here.</span></div> : <>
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
        <div><button className="attendance-save-draft" disabled={saving || syncing || counts.unmarked > 0} onClick={() => void save(false)}><Save size={15} /> Save draft</button><button className="attendance-submit" disabled={saving || counts.unmarked > 0} onClick={() => void save(true)}><CheckCheck size={15} /> {saving ? "Saving…" : "Submit attendance"}</button></div>
      </div>}
    </> : reportLoading ? <div className="attendance-loading"><LoaderCircle size={19} /> Loading attendance report…</div> : !reportRows.length ? <div className="attendance-empty"><FileBarChart size={28} /><strong>No attendance records in this period</strong><span>Submitted and draft class registers will appear here once attendance has been recorded.</span></div> : <>
      <div className="attendance-stats attendance-report-stats">
        <article><strong>{reportTotals.sessions}</strong><span>Sessions</span></article>
        <article><strong>{reportTotals.students}</strong><span>Student records</span></article>
        <article className="present"><strong>{reportTotals.present}</strong><span>Present</span></article>
        <article className="absent"><strong>{reportTotals.absent}</strong><span>Absent</span></article>
        <article className="late"><strong>{reportTotals.late}</strong><span>Late</span></article>
        <article><strong>{reportTotals.excused}</strong><span>Excused</span></article>
      </div>
      <div className="attendance-register-heading"><div><h2>Attendance history</h2><p>{displayDate(fromDate)} – {displayDate(toDate)} · {reportRows.length} recorded sessions</p></div></div>
      <div className="attendance-table-wrap"><table className="attendance-table attendance-report-table">
        <thead><tr><th>DATE</th><th>STATUS</th><th>STUDENTS</th><th>PRESENT</th><th>ABSENT</th><th>LATE</th><th>EXCUSED</th></tr></thead>
        <tbody>{reportRows.map(row => <tr key={row.attendance_date}>
          <td><strong>{displayDate(row.attendance_date)}</strong></td>
          <td><span className={`attendance-session-pill ${row.session_status}`}>{row.session_status === "submitted" ? "Submitted" : "Draft"}</span></td>
          <td>{row.total_students}</td><td>{row.present_count}</td><td>{row.absent_count}</td><td>{row.late_count}</td><td>{row.excused_count}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
  </section>;
}
