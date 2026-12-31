import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WorkspaceContentSkeleton } from "./Skeleton";
import { BellRing, CalendarDays, CheckCheck, ClipboardCheck, FileBarChart, RefreshCw, Save, Users, UserCheck, Download, Search, X } from "lucide-react";
import { supabase } from "./supabase";
import {
  cacheAttendanceRegister, getPendingAttendanceSyncs, queueAttendanceSync,
  readCachedAttendanceRegister, removePendingAttendanceSync,
} from "./attendance-offline";
import "./attendance.css";
import { downloadExcelReport } from "./excel-export";
import { localDate, monthStart, displayDate } from "./attendance-date";
import { Select } from "./SearchableSelect";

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
type StaffAttendanceStatus = "present" | "absent" | "late" | "leave";
type StaffAttendanceRow = {
  session_id: string | null;
  session_status: "draft" | "submitted" | null;
  attendance_date: string;
  membership_id: string;
  user_id: string;
  full_name: string;
  email: string;
  member_role: string;
  record_id: string | null;
  attendance_status: StaffAttendanceStatus | null;
  remarks: string | null;
};
type ParentAbsenceAlert = {
  alert_id: string;
  attendance_date: string;
  class_name: string;
  student_id: string;
  student_name: string;
  guardian_name: string;
  channel: "sms" | "unavailable";
  alert_status: "pending_review" | "missing_contact" | "cancelled" | "sent" | "failed" | "reviewed";
  created_at: string;
  reviewed_at: string | null;
  review_note: string | null;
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
function studentName(row: AttendanceRow) {
  return [row.first_name, row.other_names, row.last_name].filter(Boolean).join(" ");
}
export default function Attendance({ userId, schoolId, classes, years, canWrite, canManageStaffAttendance, onOpenStudent }: {
  userId: string; schoolId: string; classes: SchoolClass[]; years: AcademicYear[]; canWrite: boolean; canManageStaffAttendance: boolean; onOpenStudent?: (studentId: string) => void;
}) {
  const activeYear = years.find(year => year.status === "active");
  const activeClasses = useMemo(() => classes.filter(item => item.status === "active" && item.academic_year_id === activeYear?.id), [classes, activeYear?.id]);
  const [tab, setTab] = useState<"register" | "reports" | "alerts" | "staff">("register");
  const [classId, setClassId] = useState("");
  const [attendanceDate, setAttendanceDate] = useState(localDate);
  const [fromDate, setFromDate] = useState(monthStart);
  const [toDate, setToDate] = useState(localDate);
  const [rows, setRows] = useState<AttendanceRow[]>([]);
  const [studentQuery, setStudentQuery] = useState("");
  const [reportRows, setReportRows] = useState<AttendanceReportRow[]>([]);
  const [staffRows, setStaffRows] = useState<StaffAttendanceRow[]>([]);
  const [staffLoading, setStaffLoading] = useState(false);
  const [staffSaving, setStaffSaving] = useState(false);
  const [staffError, setStaffError] = useState("");
  const [alertRows, setAlertRows] = useState<ParentAbsenceAlert[]>([]);
  const [alertLoading, setAlertLoading] = useState(false);
  const [alertError, setAlertError] = useState("");
  const [alertNotes, setAlertNotes] = useState<Record<string,string>>({});
  const [reviewingAlertId, setReviewingAlertId] = useState("");
  const [loading, setLoading] = useState(false);
  const [reportLoading, setReportLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [isOnline, setIsOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncRetry, setSyncRetry] = useState(0);
  const syncingRef = useRef(false);
  const activeScopeRef = useRef({ userId, schoolId });
  activeScopeRef.current = { userId, schoolId };
  const [error, setError] = useState("");
  const [reportError, setReportError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const requestSequence = useRef(0);
  const reportRequestSequence = useRef(0);
  const alertRequestSequence = useRef(0);
  const staffRequestSequence = useRef(0);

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
        const cached = await readCachedAttendanceRegister(userId, schoolId, classId, attendanceDate);
        if (requestId !== requestSequence.current || activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
        if (cached) {
          const pending = await getPendingAttendanceSyncs(userId, schoolId);
          if (requestId !== requestSequence.current || activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
          const local = pending.find(item => item.classId === classId && item.attendanceDate === attendanceDate);
          setPendingSyncCount(pending.length);
          setRows(local ? cached.map(row => {
            const saved = local.records.find(record => record.student_id === row.student_id);
            return saved ? { ...row, attendance_status: saved.status, remarks: saved.remarks } : row;
          }) as AttendanceRow[] : cached as AttendanceRow[]);
        } else { setRows([]); setError("This class register has not been saved on this device yet. Connect to the internet and open it once before using it offline."); }
      } catch (storageError) {
        if (requestId !== requestSequence.current || activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
        setRows([]);
        setError(storageError instanceof Error ? storageError.message : "Offline register storage is unavailable.");
      }
      if (requestId !== requestSequence.current || activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
      setLoading(false);
      return;
    }
    let data: unknown = null;
    let rpcError: { message: string } | null = null;
    try {
      const response = await supabase.rpc("get_student_attendance_register", {
        p_school_id: schoolId, p_class_id: classId, p_attendance_date: attendanceDate,
      });
      data = response.data;
      rpcError = response.error;
    } catch (cause) {
      rpcError = { message: cause instanceof Error ? cause.message : "Attendance register request failed." };
    }
    if (requestId !== requestSequence.current || activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
    if (rpcError) {
      const networkFailure = !navigator.onLine || /failed to fetch|network|timeout|load failed/i.test(rpcError.message);
      if (networkFailure) {
        try {
          const cached = await readCachedAttendanceRegister(userId, schoolId, classId, attendanceDate);
          const pending = await getPendingAttendanceSyncs(userId, schoolId);
          if (requestId !== requestSequence.current || activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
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
          if (requestId !== requestSequence.current || activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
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
        await cacheAttendanceRegister(userId, schoolId, classId, attendanceDate, serverRows);
        const pending = await getPendingAttendanceSyncs(userId, schoolId);
        if (requestId !== requestSequence.current || activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
        const local = pending.find(item => item.classId === classId && item.attendanceDate === attendanceDate);
        const mergedRows = local ? serverRows.map(row => {
          const saved = local.records.find(record => record.student_id === row.student_id);
          return saved ? { ...row, attendance_status: saved.status, remarks: saved.remarks } : row;
        }) : serverRows;
        setRows(mergedRows);
      } catch {
        if (requestId !== requestSequence.current || activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
        setRows(serverRows);
      }
    }
    setLoading(false);
  }, [userId, schoolId, classId, attendanceDate, revision]);

  const loadReport = useCallback(async () => {
    const requestId = ++reportRequestSequence.current;
    if (!supabase || !schoolId || !classId || !fromDate || !toDate) { setReportRows([]); setReportLoading(false); return; }
    if (fromDate > toDate) { setReportRows([]); setReportError("The start date must be before the end date."); setReportLoading(false); return; }
    setReportLoading(true); setReportError("");
    let data: unknown = null;
    let rpcError: { message: string } | null = null;
    try {
      const response = await supabase.rpc("get_student_attendance_report", {
        p_school_id: schoolId, p_class_id: classId, p_from_date: fromDate, p_to_date: toDate,
      });
      data = response.data;
      rpcError = response.error;
    } catch (cause) {
      rpcError = { message: cause instanceof Error ? cause.message : "Attendance report request failed." };
    }
    if (requestId !== reportRequestSequence.current || activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
    if (rpcError) {
      setReportRows([]);
      setReportError(rpcError.message || "Could not load the attendance report.");
    } else {
      setReportRows(Array.isArray(data) ? data as AttendanceReportRow[] : []);
    }
    setReportLoading(false);
  }, [userId, schoolId, classId, fromDate, toDate, revision]);

  const loadStaff = useCallback(async () => {
    const requestId = ++staffRequestSequence.current;
    if (!supabase || !schoolId || !canManageStaffAttendance) { setStaffRows([]); setStaffLoading(false); return; }
    setStaffLoading(true); setStaffError("");
    let data: unknown = null;
    let rpcError: { message: string } | null = null;
    try {
      const response = await supabase.rpc("get_staff_attendance_register", {
        p_school_id: schoolId, p_attendance_date: attendanceDate,
      });
      data = response.data;
      rpcError = response.error;
    } catch (cause) {
      rpcError = { message: cause instanceof Error ? cause.message : "Staff attendance request failed." };
    }
    if (requestId !== staffRequestSequence.current || activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
    if (rpcError) {
      setStaffRows([]);
      setStaffError(rpcError.message || "Could not load the staff attendance register.");
    } else {
      setStaffRows(Array.isArray(data) ? data as StaffAttendanceRow[] : []);
    }
    setStaffLoading(false);
  }, [userId, schoolId, attendanceDate, canManageStaffAttendance]);

  const loadAlerts = useCallback(async () => {
    const requestId = ++alertRequestSequence.current;
    if (!supabase || !schoolId) { setAlertRows([]); setAlertLoading(false); return; }
    if (fromDate > toDate) { setAlertRows([]); setAlertError("The start date must be before the end date."); setAlertLoading(false); return; }
    setAlertLoading(true); setAlertError("");
    let data: unknown = null;
    let rpcError: { message: string } | null = null;
    try {
      const response = await supabase.rpc("get_parent_absence_alerts", {
        p_school_id: schoolId, p_from_date: fromDate, p_to_date: toDate,
      });
      data = response.data;
      rpcError = response.error;
    } catch (cause) {
      rpcError = { message: cause instanceof Error ? cause.message : "Parent absence alerts request failed." };
    }
    if (requestId !== alertRequestSequence.current || activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
    if (rpcError) {
      setAlertRows([]);
      setAlertError(rpcError.message || "Could not load parent absence alerts.");
    } else {
      setAlertRows(Array.isArray(data) ? data as ParentAbsenceAlert[] : []);
    }
    setAlertLoading(false);
  }, [userId, schoolId, fromDate, toDate]);

  const reviewAlert = async (alertId: string, decision: "reviewed" | "cancelled") => {
    const note = (alertNotes[alertId] ?? "").trim();
    if (!supabase || !schoolId || !canWrite || !note || note.length < 5 || note.length > 500 || reviewingAlertId) return;
    setReviewingAlertId(alertId);
    setAlertError("");
    try {
      const { error: reviewError } = await supabase.rpc("review_parent_absence_alert", {
        p_school_id: schoolId, p_alert_id: alertId, p_decision: decision, p_note: note,
      });
      if (reviewError) setAlertError(reviewError.message || "The parent alert could not be reviewed.");
      else {
        setAlertNotes(current => ({ ...current, [alertId]: "" }));
        setNotice(decision === "reviewed" ? "Parent alert marked as reviewed. No message was sent." : "Parent alert dismissed. No message was sent.");
        await loadAlerts();
      }
    } catch (cause) {
      setAlertError(cause instanceof Error ? cause.message : "The parent alert could not be reviewed.");
    } finally {
      setReviewingAlertId("");
    }
  };


  useEffect(() => {
    const updateConnection = () => setIsOnline(navigator.onLine);
    window.addEventListener("online", updateConnection);
    window.addEventListener("offline", updateConnection);
    return () => {
      window.removeEventListener("online", updateConnection);
      window.removeEventListener("offline", updateConnection);
    };
  }, []);

  useEffect(() => {
    // Never leave one account's cached register visible while another account or school loads.
    setRows([]);
    setReportRows([]);
    setStaffRows([]);
    setAlertRows([]);
    setAlertNotes({});
    setReviewingAlertId("");
    setPendingSyncCount(0);
    setLoading(false);
    setReportLoading(false);
    setStaffLoading(false);
    setAlertLoading(false);
    setSaving(false);
    setStaffSaving(false);
    setError("");
    setReportError("");
    setStaffError("");
    setAlertError("");
    setNotice("");
  }, [userId, schoolId]);

  const syncPending = useCallback(async () => {
    if (!supabase || !canWrite || !schoolId || !navigator.onLine || syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    try {
      const pending = await getPendingAttendanceSyncs(userId, schoolId);
      if (activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
      setPendingSyncCount(pending.length);
      for (const item of pending) {
        if (!navigator.onLine || activeScopeRef.current.userId !== item.userId || activeScopeRef.current.schoolId !== item.schoolId) break;
        const { data: authData, error: authError } = await supabase.auth.getUser();
        if (authError || authData.user?.id !== item.userId || activeScopeRef.current.userId !== item.userId || activeScopeRef.current.schoolId !== item.schoolId) break;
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
      const remaining = await getPendingAttendanceSyncs(userId, schoolId);
      if (activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
      setPendingSyncCount(remaining.length);
      if (pending.length > remaining.length) {
        setNotice(remaining.length ? "Some attendance records synchronised. More are still pending." : "All offline attendance has synchronised successfully.");
        setRevision(value => value + 1);
      }
    } catch {
      // Keep queued records for the next connection attempt.
    } finally {
      const scopeChanged = activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId;
      syncingRef.current = false;
      setSyncing(false);
      if (scopeChanged) setSyncRetry(value => value + 1);
    }
  }, [userId, schoolId, canWrite]);

  useEffect(() => { void syncPending(); }, [syncPending, isOnline, syncRetry]);

  useEffect(() => { if (tab === "register") void load(); }, [load, tab]);
  useEffect(() => { if (tab === "reports") void loadReport(); }, [loadReport, tab]);
  useEffect(() => { if (tab === "alerts") void loadAlerts(); }, [loadAlerts, tab]);
  useEffect(() => { if (tab === "staff") void loadStaff(); }, [loadStaff, tab]);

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
  const exportReportExcel = () => {
    if (!reportRows.length) return;
    const classLabel = classes.find(item => item.id === classId);
    const className = [classLabel?.name, classLabel?.stream].filter(Boolean).join(" · ") || "Class";
    downloadExcelReport({
      fileName: `attendance-${classId}-${fromDate}-${toDate}.xlsx`,
      title: "Attendance register",
      subtitle: `${className} · ${displayDate(fromDate)} – ${displayDate(toDate)}`,
      sheets: [{
        name: "Attendance",
        headers: ["Date", "Class", "Session status", "Student records", "Present", "Absent", "Late", "Excused", "Last updated"],
        rows: reportRows.map(row => [
          row.attendance_date, className, row.session_status ?? "—", Number(row.total_students),
          Number(row.present_count), Number(row.absent_count), Number(row.late_count), Number(row.excused_count), row.last_updated ?? "",
        ]),
        widths: [15, 24, 17, 16, 13, 13, 13, 13, 23],
        totals: ["TOTALS", className, "", reportTotals.students, reportTotals.present, reportTotals.absent, reportTotals.late, reportTotals.excused, ""],
      }],
    });
  };

  const sessionStatus = rows.find(row => row.session_status)?.session_status ?? null;
  const visibleRows = useMemo(() => {
    const term = studentQuery.trim().toLocaleLowerCase();
    if (!term) return rows;
    return rows.filter(row => [
      studentName(row), row.student_id_number, row.admission_number,
    ].some(value => value.toLocaleLowerCase().includes(term)));
  }, [rows, studentQuery]);

  const updateRow = (studentId: string, patch: Partial<AttendanceRow>) => {
    setRows(current => current.map(row => row.student_id === studentId ? { ...row, ...patch } : row));
  };
  const markAll = (status: AttendanceStatus) => {
    setRows(current => current.map(row => ({ ...row, attendance_status: status })));
  };
  const updateStaffRow = (membershipId: string, patch: Partial<StaffAttendanceRow>) => {
    setStaffRows(current => current.map(row => row.membership_id === membershipId ? { ...row, ...patch } : row));
  };
  const saveStaff = async (submit: boolean) => {
    if (!supabase || !canManageStaffAttendance || !schoolId || !staffRows.length) return;
    if (staffRows.some(row => !row.attendance_status)) {
      setStaffError("Mark every teacher and staff member before saving the register.");
      return;
    }
    setStaffSaving(true); setStaffError(""); setNotice("");
    const requestUserId = userId, requestSchoolId = schoolId;
    try {
      const { error: rpcError } = await supabase.rpc("save_staff_attendance_register", {
        p_school_id: schoolId,
        p_attendance_date: attendanceDate,
        p_submit: submit,
        p_records: staffRows.map(row => ({
          membership_id: row.membership_id,
          status: row.attendance_status,
          remarks: row.remarks?.trim() || null,
        })),
      });
      if (activeScopeRef.current.userId !== requestUserId || activeScopeRef.current.schoolId !== requestSchoolId) return;
      if (rpcError) setStaffError(rpcError.message || "Staff attendance could not be saved.");
      else {
        setNotice(submit ? "Staff attendance submitted successfully." : "Staff attendance draft saved.");
        await loadStaff();
      }
    } catch (cause) {
      if (activeScopeRef.current.userId === requestUserId && activeScopeRef.current.schoolId === requestSchoolId) {
        setStaffError(cause instanceof Error ? cause.message : "Staff attendance could not be saved. Check your connection and try again.");
      }
    } finally {
      if (activeScopeRef.current.userId === requestUserId && activeScopeRef.current.schoolId === requestSchoolId) setStaffSaving(false);
    }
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
      await queueAttendanceSync({ userId, schoolId, classId, attendanceDate, submit, records });
      if (activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
      const pending = await getPendingAttendanceSyncs(userId, schoolId);
      if (activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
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
    let rpcError: { message: string } | null = null;
    try {
      const response = await supabase.rpc("save_student_attendance_register", {
        p_school_id: schoolId,
        p_class_id: classId,
        p_attendance_date: attendanceDate,
        p_submit: submit,
        p_records: records,
      });
      rpcError = response.error;
    } catch (cause) {
      rpcError = { message: cause instanceof Error ? cause.message : "Attendance save request failed." };
    }
    if (activeScopeRef.current.userId !== userId || activeScopeRef.current.schoolId !== schoolId) return;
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
      <button type="button" role="tab" aria-selected={tab === "alerts"} className={tab === "alerts" ? "active" : ""} onClick={() => setTab("alerts")}><BellRing size={15} /> Parent alerts</button>
      {canManageStaffAttendance && <button type="button" role="tab" aria-selected={tab === "staff"} className={tab === "staff" ? "active" : ""} onClick={() => setTab("staff")}><UserCheck size={15} /> Staff register</button>}
    </div>

    <div className="attendance-toolbar">
      <div className="attendance-filters">
        {tab !== "staff" && tab !== "alerts" && <label>Academic year<span>{activeYear?.name ?? "No active academic year"}</span></label>}
        {tab !== "staff" && tab !== "alerts" && <label>Class<Select value={classId} onChange={event => setClassId(event.target.value)} disabled={!activeClasses.length}>
          {activeClasses.map(item => <option key={item.id} value={item.id}>{item.name}{item.stream ? ` · ${item.stream}` : ""}</option>)}
        </Select></label>}
        {tab === "register" || tab === "staff" ? <label>Date<span className="attendance-date-input"><CalendarDays size={15} /><input type="date" value={attendanceDate} onChange={event => setAttendanceDate(event.target.value)} /></span></label> : <>
          <label>From<span className="attendance-date-input"><CalendarDays size={15} /><input type="date" value={fromDate} max={toDate} onChange={event => setFromDate(event.target.value)} /></span></label>
          <label>To<span className="attendance-date-input"><CalendarDays size={15} /><input type="date" value={toDate} min={fromDate} onChange={event => setToDate(event.target.value)} /></span></label>
        </>}
      </div>
      <button className="attendance-refresh" onClick={() => void (tab === "register" ? load() : tab === "reports" ? loadReport() : tab === "alerts" ? loadAlerts() : loadStaff())} disabled={loading || reportLoading || alertLoading || staffLoading}><RefreshCw size={15} /> Refresh</button>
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
    {tab === "alerts" && alertError && <div className="attendance-message error" role="alert">{alertError}</div>}
    {tab === "staff" && staffError && <div className="attendance-message error" role="alert">{staffError}</div>}

    {tab === "staff" ? staffLoading ? <WorkspaceContentSkeleton /> : !canManageStaffAttendance ? <div className="attendance-empty"><UserCheck size={28} /><strong>Staff attendance access is restricted</strong><span>Only authorised school administrators can manage staff attendance.</span></div> : !staffRows.length ? <div className="attendance-empty"><UserCheck size={28} /><strong>No active teachers or staff found</strong><span>Active teacher and staff memberships will appear here.</span></div> : <>
      <div className="attendance-stats">
        <article><strong>{staffRows.length}</strong><span>Staff members</span></article>
        <article className="present"><strong>{staffRows.filter(row => row.attendance_status === "present").length}</strong><span>Present</span></article>
        <article className="absent"><strong>{staffRows.filter(row => row.attendance_status === "absent").length}</strong><span>Absent</span></article>
        <article className="late"><strong>{staffRows.filter(row => row.attendance_status === "late").length}</strong><span>Late</span></article>
        <article className="unmarked"><strong>{staffRows.filter(row => !row.attendance_status).length}</strong><span>Unmarked</span></article>
      </div>
      <div className="attendance-register-heading"><div><h2>Teacher and staff register</h2><p>{displayDate(attendanceDate)} · {staffRows.length} active members</p></div></div>
      <div className="attendance-table-wrap"><table className="attendance-table">
        <thead><tr><th>STAFF MEMBER</th><th>ROLE</th><th>ATTENDANCE</th><th>REMARKS</th></tr></thead>
        <tbody>{staffRows.map(row => <tr key={row.membership_id}>
          <td><strong>{row.full_name || row.email}</strong><small>{row.email}</small></td>
          <td>{row.member_role.replaceAll("_", " ")}</td>
          <td><div className="attendance-status-options">{(["present","absent","late","leave"] as StaffAttendanceStatus[]).map(status => <button key={status} type="button" disabled={staffSaving} className={row.attendance_status === status ? `selected ${status === "leave" ? "excused" : status}` : ""} onClick={() => updateStaffRow(row.membership_id,{attendance_status:status})}>{status === "leave" ? "On leave" : status[0].toUpperCase()+status.slice(1)}</button>)}</div></td>
          <td><input className="attendance-remarks" value={row.remarks ?? ""} disabled={staffSaving} maxLength={500} placeholder="Optional note" onChange={event => updateStaffRow(row.membership_id,{remarks:event.target.value})} /></td>
        </tr>)}</tbody>
      </table></div>
      <div className="attendance-save-row">
        <span>{staffRows.some(row => !row.attendance_status) ? `${staffRows.filter(row => !row.attendance_status).length} member(s) still need a status` : "All staff members have been marked"}</span>
        <div><button className="attendance-save-draft" disabled={staffSaving || staffRows.some(row => !row.attendance_status)} onClick={() => void saveStaff(false)}><Save size={15} /> Save draft</button><button className="attendance-submit" disabled={staffSaving || staffRows.some(row => !row.attendance_status)} onClick={() => void saveStaff(true)}><CheckCheck size={15} /> {staffSaving ? "Saving…" : "Submit staff attendance"}</button></div>
      </div>
    </> : tab === "alerts" ? alertLoading ? <WorkspaceContentSkeleton /> : <>
      <div className="attendance-alert-notice"><BellRing size={16} /><span>Alerts are created when an absent mark is submitted. They are queued for review only; EduManager does not send SMS or email automatically.</span></div>
      <div className="attendance-stats attendance-alert-stats">
        <article><strong>{alertRows.length}</strong><span>Total alerts</span></article>
        <article className="absent"><strong>{alertRows.filter(row => row.alert_status === "pending_review").length}</strong><span>Pending review</span></article>
        <article><strong>{alertRows.filter(row => row.alert_status === "missing_contact").length}</strong><span>Missing contact</span></article>
        <article><strong>{alertRows.filter(row => row.alert_status === "cancelled").length}</strong><span>Cancelled</span></article>
        <article><strong>{alertRows.filter(row => row.alert_status === "reviewed").length}</strong><span>Reviewed</span></article>
      </div>
      {!alertRows.length ? <div className="attendance-empty"><BellRing size={28} /><strong>No parent absence alerts</strong><span>Alerts for submitted absences will appear here for linked guardians. Missing or unapproved SMS contacts will be flagged.</span></div> : <div className="attendance-table-wrap"><table className="attendance-table attendance-report-table">
        <thead><tr><th>DATE</th><th>STUDENT</th><th>CLASS</th><th>GUARDIAN</th><th>CHANNEL</th><th>STATUS</th><th>REVIEW</th></tr></thead>
        <tbody>{alertRows.map(row => <tr key={row.alert_id}>
          <td><strong>{displayDate(row.attendance_date)}</strong></td>
          <td>{onOpenStudent ? <button type="button" className="attendance-student-link" onClick={() => onOpenStudent(row.student_id)}>{row.student_name}</button> : row.student_name}</td><td>{row.class_name}</td><td>{row.guardian_name}</td>
          <td><span className="attendance-channel-pill">{row.channel === "sms" ? "SMS" : "Unavailable"}</span></td>
          <td><span className={`attendance-alert-status ${row.alert_status}`}>{row.alert_status.replaceAll("_", " ")}</span>{row.reviewed_at && <small>Reviewed {displayDate(row.reviewed_at.slice(0,10))}</small>}{row.review_note && <small>{row.review_note}</small>}</td>
          <td>{row.alert_status === "pending_review" && canWrite ? <div className="attendance-alert-review"><input aria-label={`Review note for ${row.student_name}`} value={alertNotes[row.alert_id] ?? ""} maxLength={500} placeholder="Review note (min. 5 characters)" onChange={event => setAlertNotes(current => ({ ...current, [row.alert_id]: event.target.value }))}/><div><button type="button" disabled={reviewingAlertId !== "" || (alertNotes[row.alert_id] ?? "").trim().length < 5} onClick={() => void reviewAlert(row.alert_id,"reviewed")}>{reviewingAlertId === row.alert_id ? "Saving…" : "Mark reviewed"}</button><button type="button" disabled={reviewingAlertId !== "" || (alertNotes[row.alert_id] ?? "").trim().length < 5} onClick={() => void reviewAlert(row.alert_id,"cancelled")}>Dismiss</button></div></div> : <span className="attendance-review-readonly">{row.review_note || (row.alert_status === "pending_review" ? "Review permission required" : "—")}</span>}</td>
        </tr>)}</tbody>
      </table></div>}
    </> : !activeYear || !activeClasses.length ? <div className="attendance-empty"><ClipboardCheck size={28} /><strong>No active class available</strong><span>Create an active academic year and class before taking attendance.</span></div> : tab === "register" ? loading ? <WorkspaceContentSkeleton /> : !rows.length ? <div className="attendance-empty"><Users size={28} /><strong>No students enrolled in this class</strong><span>Only active students with an enrolment covering the selected date appear here.</span></div> : <>
      <div className="attendance-stats">
        <article><strong>{rows.length}</strong><span>Students</span></article>
        <article className="present"><strong>{counts.present}</strong><span>Present</span></article>
        <article className="absent"><strong>{counts.absent}</strong><span>Absent</span></article>
        <article className="late"><strong>{counts.late}</strong><span>Late</span></article>
        <article className="unmarked"><strong>{counts.unmarked}</strong><span>Unmarked</span></article>
      </div>
      <div className="attendance-register-heading">
        <div><h2>Class register</h2><p>{rows.length} enrolled students · {sessionStatus === "submitted" ? "Previously submitted" : sessionStatus === "draft" ? "Draft in progress" : "Not yet marked"}</p></div>
        <div className="attendance-register-tools">
          <label className="attendance-student-search"><Search size={15} /><input type="search" value={studentQuery} onChange={event => setStudentQuery(event.target.value)} placeholder="Find a student…" aria-label="Search students by name or ID" />{studentQuery && <button type="button" onClick={() => setStudentQuery("")} aria-label="Clear student search"><X size={14} /></button>}</label>
          {canWrite && <div className="attendance-bulk-actions"><button onClick={() => markAll("present")}>Mark all present</button><button onClick={() => markAll("absent")}>Mark all absent</button></div>}
        </div>
      </div>
      <div className="attendance-table-wrap"><table className="attendance-table">
        <thead><tr><th>STUDENT</th><th>ADMISSION NO.</th><th>ATTENDANCE</th><th>REMARKS</th></tr></thead>
        <tbody>{visibleRows.map(row => <tr key={row.student_id}>
          <td>{onOpenStudent ? <button type="button" className="attendance-student-link" onClick={() => onOpenStudent(row.student_id)}>{studentName(row)}</button> : <strong>{studentName(row)}</strong>}<small>{row.student_id_number}</small></td>
          <td>{row.admission_number}</td>
          <td><div className="attendance-status-options">{statuses.map(status => <button key={status.value} type="button" disabled={!canWrite} className={row.attendance_status === status.value ? `selected ${status.value}` : ""} onClick={() => updateRow(row.student_id, { attendance_status: status.value })}>{status.label}</button>)}</div></td>
          <td><input className="attendance-remarks" value={row.remarks ?? ""} disabled={!canWrite} maxLength={500} placeholder="Optional note" onChange={event => updateRow(row.student_id, { remarks: event.target.value })} /></td>
        </tr>)}</tbody>
      </table></div>
      {visibleRows.length === 0 && rows.length > 0 && <div className="attendance-filter-empty" role="status">No students match “{studentQuery}”. Try a name, student ID or admission number.</div>}
      {canWrite && <div className="attendance-save-row">
        <span>{counts.unmarked ? `${counts.unmarked} student(s) still need a status` : "All students have been marked"}</span>
        <div><button className="attendance-save-draft" disabled={saving || syncing || counts.unmarked > 0} onClick={() => void save(false)}><Save size={15} /> Save draft</button><button className="attendance-submit" disabled={saving || counts.unmarked > 0} onClick={() => void save(true)}><CheckCheck size={15} /> {saving ? "Saving…" : "Submit attendance"}</button></div>
      </div>}
    </> : reportLoading ? <WorkspaceContentSkeleton /> : !reportRows.length ? <div className="attendance-empty"><FileBarChart size={28} /><strong>No attendance records in this period</strong><span>Submitted and draft class registers will appear here once attendance has been recorded.</span></div> : <>
      <div className="attendance-stats attendance-report-stats">
        <article><strong>{reportTotals.sessions}</strong><span>Sessions</span></article>
        <article><strong>{reportTotals.students}</strong><span>Student records</span></article>
        <article className="present"><strong>{reportTotals.present}</strong><span>Present</span></article>
        <article className="absent"><strong>{reportTotals.absent}</strong><span>Absent</span></article>
        <article className="late"><strong>{reportTotals.late}</strong><span>Late</span></article>
        <article><strong>{reportTotals.excused}</strong><span>Excused</span></article>
      </div>
      <div className="attendance-register-heading"><div><h2>Attendance history</h2><p>{displayDate(fromDate)} – {displayDate(toDate)} · {reportRows.length} recorded sessions</p></div><button className="attendance-refresh" onClick={exportReportExcel}><Download size={15} /> Export Excel</button></div>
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
