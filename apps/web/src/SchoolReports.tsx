import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Download, FileSpreadsheet, LoaderCircle } from "lucide-react";
import { supabase } from "./supabase";
import { downloadExcelReport } from "./excel-export";
import "./school-reports.css";

type SchoolClass = { id: string; name: string; stream: string | null; status: string };
type Student = { id: string; status: string };
type ClassEnrolment = { student_id: string; class_id: string; academic_year_id: string; status: string };
type AcademicYear = { id: string; name: string; status: string };
type PayrollReportRow = {
  period_start: string; period_end: string; run_status: string; currency: string; employee_count: number;
  total_gross: number; total_employee_deductions: number; total_employer_contributions: number; total_net: number; paid_at: string | null;
};
type FeeCollectionReportRow = {
  payment_date: string; currency_code: string; payment_method: string;
  confirmed_count: number; confirmed_amount: number; reversed_count: number; reversed_amount: number;
};
type AttendanceReportRow = {
  attendance_date: string; session_status: string; total_students: number;
  present_count: number; absent_count: number; late_count: number; excused_count: number;
  last_updated: string | null;
};

function localDateValue(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
}
function dateLabel(value: string) {
  const date = new Date(`${value}T12:00:00`);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("en-MW", { dateStyle: "medium" }).format(date);
}
function isPayrollReportRow(value: unknown): value is PayrollReportRow {
  return typeof value === "object" && value !== null
    && typeof (value as PayrollReportRow).period_start === "string"
    && typeof (value as PayrollReportRow).period_end === "string"
    && typeof (value as PayrollReportRow).run_status === "string"
    && typeof (value as PayrollReportRow).currency === "string"
    && typeof (value as PayrollReportRow).employee_count === "number"
    && typeof (value as PayrollReportRow).total_gross === "number"
    && typeof (value as PayrollReportRow).total_employee_deductions === "number"
    && typeof (value as PayrollReportRow).total_employer_contributions === "number"
    && typeof (value as PayrollReportRow).total_net === "number"
    && (typeof (value as PayrollReportRow).paid_at === "string" || (value as PayrollReportRow).paid_at === null);
}
function isFeeCollectionRow(value: unknown): value is FeeCollectionReportRow {
  return typeof value === "object" && value !== null
    && typeof (value as FeeCollectionReportRow).payment_date === "string"
    && typeof (value as FeeCollectionReportRow).currency_code === "string"
    && typeof (value as FeeCollectionReportRow).payment_method === "string"
    && typeof (value as FeeCollectionReportRow).confirmed_count === "number"
    && typeof (value as FeeCollectionReportRow).confirmed_amount === "number"
    && typeof (value as FeeCollectionReportRow).reversed_count === "number"
    && typeof (value as FeeCollectionReportRow).reversed_amount === "number";
}
function isAttendanceRow(value: unknown): value is AttendanceReportRow {
  return typeof value === "object" && value !== null
    && typeof (value as AttendanceReportRow).attendance_date === "string"
    && typeof (value as AttendanceReportRow).session_status === "string"
    && typeof (value as AttendanceReportRow).total_students === "number"
    && typeof (value as AttendanceReportRow).present_count === "number"
    && typeof (value as AttendanceReportRow).absent_count === "number"
    && typeof (value as AttendanceReportRow).late_count === "number"
    && typeof (value as AttendanceReportRow).excused_count === "number";
}

export default function SchoolReports({ schoolId, classes, students, enrolments, years, canReadStudents, canReadAttendance, canReadFinance, canReadPayroll }: {
  schoolId: string; classes: SchoolClass[]; students: Student[]; enrolments: ClassEnrolment[]; years: AcademicYear[];
  canReadStudents: boolean; canReadAttendance: boolean; canReadFinance: boolean; canReadPayroll: boolean;
}) {
  const activeYear = years.find(year => year.status === "active") ?? null;
  const [enrolmentYearId, setEnrolmentYearId] = useState(activeYear?.id ?? "");
  const [attendanceClassId, setAttendanceClassId] = useState("");
  const today = useMemo(() => localDateValue(new Date()), []);
  const monthAgo = useMemo(() => {
    const date = new Date(); date.setDate(date.getDate()-29); return localDateValue(date);
  }, []);
  const [fromDate, setFromDate] = useState(monthAgo);
  const [toDate, setToDate] = useState(today);
  const [attendanceRows, setAttendanceRows] = useState<AttendanceReportRow[]>([]);
  const [attendanceLoading, setAttendanceLoading] = useState(false);
  const [attendanceError, setAttendanceError] = useState("");
  const [attendanceLoaded, setAttendanceLoaded] = useState(false);
  const attendanceRequestVersion = useRef(0);
  const [financeFromDate, setFinanceFromDate] = useState(monthAgo);
  const [financeToDate, setFinanceToDate] = useState(today);
  const [financeRows, setFinanceRows] = useState<FeeCollectionReportRow[]>([]);
  const [financeLoading, setFinanceLoading] = useState(false);
  const [financeError, setFinanceError] = useState("");
  const [financeLoaded, setFinanceLoaded] = useState(false);
  const financeRequestVersion = useRef(0);
  const [payrollFromDate, setPayrollFromDate] = useState(monthAgo);
  const [payrollToDate, setPayrollToDate] = useState(today);
  const [payrollRows, setPayrollRows] = useState<PayrollReportRow[]>([]);
  const [payrollLoading, setPayrollLoading] = useState(false);
  const [payrollError, setPayrollError] = useState("");
  const [payrollLoaded, setPayrollLoaded] = useState(false);
  const payrollRequestVersion = useRef(0);

  const activeStudentCount = students.filter(student => student.status === "active").length;
  const filteredEnrolments = useMemo(() => enrolments.filter(enrolment =>
    enrolment.status === "active"
    && (!enrolmentYearId || enrolment.academic_year_id === enrolmentYearId)
  ), [enrolments, enrolmentYearId]);
  const enrolmentRows = useMemo(() => {
    const counts = new Map<string, number>();
    for (const enrolment of filteredEnrolments) counts.set(enrolment.class_id, (counts.get(enrolment.class_id) ?? 0) + 1);
    return classes
      .map(item => ({ ...item, enrolmentCount: counts.get(item.id) ?? 0 }))
      .filter(item => item.enrolmentCount > 0)
      .sort((a,b) => a.name.localeCompare(b.name) || (a.stream ?? "").localeCompare(b.stream ?? ""));
  }, [classes, filteredEnrolments]);

  const loadAttendance = useCallback(async () => {
    const version = ++attendanceRequestVersion.current;
    setAttendanceError(""); setAttendanceLoaded(false);
    if (!attendanceClassId) {
      setAttendanceRows([]); setAttendanceLoaded(false); setAttendanceLoading(false);
      return;
    }
    if (!supabase) {
      setAttendanceError("Attendance reporting is unavailable."); setAttendanceRows([]); setAttendanceLoading(false);
      return;
    }
    if (!fromDate || !toDate || fromDate > toDate) {
      setAttendanceError("Choose a valid attendance date range."); setAttendanceRows([]); setAttendanceLoading(false);
      return;
    }
    const days = Math.floor((new Date(`${toDate}T00:00:00`).getTime()-new Date(`${fromDate}T00:00:00`).getTime())/86400000);
    if (days > 365) {
      setAttendanceError("Attendance reports can cover up to 366 days."); setAttendanceRows([]); setAttendanceLoading(false);
      return;
    }
    setAttendanceLoading(true); setAttendanceRows([]);
    try {
      const { data, error } = await supabase.rpc("get_student_attendance_report", {
        p_school_id: schoolId, p_class_id: attendanceClassId, p_from_date: fromDate, p_to_date: toDate,
      });
      if (version !== attendanceRequestVersion.current) return;
      if (error) {
        setAttendanceError("The attendance report could not be loaded. Check your attendance-report permission and try again.");
        setAttendanceRows([]);
      } else if (!Array.isArray(data) || !data.every(isAttendanceRow)) {
        setAttendanceError("EduManager received an incomplete attendance report.");
        setAttendanceRows([]);
      } else {
        setAttendanceRows(data as AttendanceReportRow[]);
        setAttendanceLoaded(true);
      }
    } catch {
      if (version === attendanceRequestVersion.current) {
        setAttendanceError("The attendance report could not be loaded. Check your connection and try again.");
        setAttendanceRows([]);
      }
    } finally {
      if (version === attendanceRequestVersion.current) setAttendanceLoading(false);
    }
  }, [schoolId, attendanceClassId, fromDate, toDate]);

  useEffect(() => () => { attendanceRequestVersion.current += 1; }, [loadAttendance]);
  useEffect(() => {
    setAttendanceLoaded(false); setAttendanceRows([]); setAttendanceError("");
  }, [attendanceClassId, fromDate, toDate]);

  const loadFinance = useCallback(async () => {
    const version = ++financeRequestVersion.current;
    setFinanceError(""); setFinanceLoaded(false);
    if (!supabase) {
      setFinanceError("Finance reporting is unavailable."); setFinanceRows([]); setFinanceLoading(false);
      return;
    }
    if (!financeFromDate || !financeToDate || financeFromDate > financeToDate) {
      setFinanceError("Choose a valid fee collection date range."); setFinanceRows([]); setFinanceLoading(false);
      return;
    }
    const days = Math.floor((new Date(`${financeToDate}T00:00:00`).getTime()-new Date(`${financeFromDate}T00:00:00`).getTime())/86400000);
    if (days > 365) {
      setFinanceError("Fee collection reports can cover up to 366 days."); setFinanceRows([]); setFinanceLoading(false);
      return;
    }
    setFinanceLoading(true); setFinanceRows([]);
    try {
      const { data, error } = await supabase.rpc("get_school_fee_collection_report", {
        p_school_id: schoolId, p_from_date: financeFromDate, p_to_date: financeToDate,
      });
      if (version !== financeRequestVersion.current) return;
      if (error) {
        setFinanceError("The fee collection report could not be loaded. Check your finance-report permission and try again.");
        setFinanceRows([]);
      } else if (!Array.isArray(data) || !data.every(isFeeCollectionRow)) {
        setFinanceError("EduManager received an incomplete fee collection report.");
        setFinanceRows([]);
      } else {
        setFinanceRows(data as FeeCollectionReportRow[]);
        setFinanceLoaded(true);
      }
    } catch {
      if (version === financeRequestVersion.current) {
        setFinanceError("The fee collection report could not be loaded. Check your connection and try again.");
        setFinanceRows([]);
      }
    } finally {
      if (version === financeRequestVersion.current) setFinanceLoading(false);
    }
  }, [schoolId, financeFromDate, financeToDate]);

  useEffect(() => () => { financeRequestVersion.current += 1; }, [loadFinance]);
  useEffect(() => {
    setFinanceLoaded(false); setFinanceRows([]); setFinanceError("");
  }, [financeFromDate, financeToDate]);

  const loadPayroll = useCallback(async () => {
    const version = ++payrollRequestVersion.current;
    setPayrollError(""); setPayrollLoaded(false);
    if (!supabase) {
      setPayrollError("Payroll reporting is unavailable."); setPayrollRows([]); setPayrollLoading(false);
      return;
    }
    if (!payrollFromDate || !payrollToDate || payrollFromDate > payrollToDate) {
      setPayrollError("Choose a valid payroll date range."); setPayrollRows([]); setPayrollLoading(false);
      return;
    }
    const days = Math.floor((new Date(`${payrollToDate}T00:00:00`).getTime()-new Date(`${payrollFromDate}T00:00:00`).getTime())/86400000);
    if (days > 365) {
      setPayrollError("Payroll reports can cover up to 366 days."); setPayrollRows([]); setPayrollLoading(false);
      return;
    }
    setPayrollLoading(true); setPayrollRows([]);
    try {
      const { data, error } = await supabase.rpc("get_school_payroll_report", {
        p_school_id: schoolId, p_from_date: payrollFromDate, p_to_date: payrollToDate,
      });
      if (version !== payrollRequestVersion.current) return;
      if (error) {
        setPayrollError("The payroll report could not be loaded. Check your payroll-read permission and try again.");
        setPayrollRows([]);
      } else if (!Array.isArray(data) || !data.every(isPayrollReportRow)) {
        setPayrollError("EduManager received an incomplete payroll report.");
        setPayrollRows([]);
      } else {
        setPayrollRows(data as PayrollReportRow[]);
        setPayrollLoaded(true);
      }
    } catch {
      if (version === payrollRequestVersion.current) {
        setPayrollError("The payroll report could not be loaded. Check your connection and try again.");
        setPayrollRows([]);
      }
    } finally {
      if (version === payrollRequestVersion.current) setPayrollLoading(false);
    }
  }, [schoolId, payrollFromDate, payrollToDate]);

  useEffect(() => () => { payrollRequestVersion.current += 1; }, [loadPayroll]);
  useEffect(() => {
    setPayrollLoaded(false); setPayrollRows([]); setPayrollError("");
  }, [payrollFromDate, payrollToDate]);

  const payrollTotals = useMemo(() => {
    const totals = new Map<string, { net: number; paidRuns: number }>();
    for (const row of payrollRows) {
      if (row.run_status !== "paid") continue;
      const current = totals.get(row.currency) ?? { net: 0, paidRuns: 0 };
      current.net += row.total_net;
      current.paidRuns += 1;
      totals.set(row.currency, current);
    }
    return [...totals.entries()].map(([currency, values]) => ({ currency, ...values }));
  }, [payrollRows]);
  const paidPayrollRunCount = payrollRows.filter(row => row.run_status === "paid").length;

  function exportPayroll() {
    if (!payrollRows.length) return;
    downloadExcelReport({
      fileName: "school-payroll-report",
      title: "School payroll summary",
      subtitle: `${payrollFromDate} to ${payrollToDate}`,
      sheets: [{
        name: "Payroll runs",
        headers: ["Period start", "Period end", "Status", "Currency", "Employees", "Gross pay", "Employee deductions", "Employer contributions", "Net pay", "Marked paid at"],
        rows: payrollRows.map(row => [row.period_start, row.period_end, row.run_status, row.currency, row.employee_count, row.total_gross, row.total_employee_deductions, row.total_employer_contributions, row.total_net, row.paid_at ?? ""]),
        widths: [16, 16, 14, 12, 12, 18, 22, 24, 18, 24],
      }],
    });
  }

  const financeTotals = useMemo(() => {
    const totals = new Map<string, { confirmedCount: number; confirmedAmount: number; reversedCount: number; reversedAmount: number }>();
    for (const row of financeRows) {
      const current = totals.get(row.currency_code) ?? { confirmedCount: 0, confirmedAmount: 0, reversedCount: 0, reversedAmount: 0 };
      current.confirmedCount += row.confirmed_count;
      current.confirmedAmount += row.confirmed_amount;
      current.reversedCount += row.reversed_count;
      current.reversedAmount += row.reversed_amount;
      totals.set(row.currency_code, current);
    }
    return [...totals.entries()].map(([currency, values]) => ({ currency, ...values }));
  }, [financeRows]);

  function exportFinance() {
    if (!financeRows.length) return;
    downloadExcelReport({
      fileName: "fee-collection-report",
      title: "School fee collection report",
      subtitle: `${financeFromDate} to ${financeToDate}`,
      sheets: [{
        name: "Fee collections",
        headers: ["Date", "Currency", "Payment method", "Confirmed receipts", "Confirmed amount", "Reversed receipts", "Reversed amount"],
        rows: financeRows.map(row => [row.payment_date, row.currency_code, row.payment_method, row.confirmed_count, row.confirmed_amount, row.reversed_count, row.reversed_amount]),
        widths: [16, 12, 18, 18, 20, 18, 20],
      }],
    });
  }

  const present = attendanceRows.reduce((sum,row) => sum + row.present_count, 0);
  const absent = attendanceRows.reduce((sum,row) => sum + row.absent_count, 0);
  const late = attendanceRows.reduce((sum,row) => sum + row.late_count, 0);
  const excused = attendanceRows.reduce((sum,row) => sum + row.excused_count, 0);
  const recorded = present + absent + late + excused;
  const presentShare = recorded ? (present / recorded) * 100 : 0;

  function exportEnrolments() {
    if (!canReadStudents || !enrolmentRows.length) return;
    downloadExcelReport({
      fileName: "school-enrolment-summary",
      title: "School enrolment summary",
      subtitle: enrolmentYearId ? years.find(year => year.id === enrolmentYearId)?.name ?? "Selected academic year" : "All academic years",
      sheets: [{
        name: "Enrolment by class",
        headers: ["Class", "Stream", "Active enrolments"],
        rows: enrolmentRows.map(item => [item.name, item.stream ?? "", item.enrolmentCount]),
        widths: [28, 18, 20],
      }],
    });
  }

  function exportAttendance() {
    if (!attendanceRows.length) return;
    const selectedClass = classes.find(item => item.id === attendanceClassId);
    downloadExcelReport({
      fileName: "student-attendance-report",
      title: "Student attendance report",
      subtitle: `${selectedClass?.name ?? "Selected class"} · ${fromDate} to ${toDate}`,
      sheets: [{
        name: "Daily attendance",
        headers: ["Date", "Session status", "Students recorded", "Present", "Absent", "Late", "Excused", "Last updated"],
        rows: attendanceRows.map(row => [row.attendance_date, row.session_status, row.total_students, row.present_count, row.absent_count, row.late_count, row.excused_count, row.last_updated ?? ""]),
        widths: [16, 16, 18, 12, 12, 12, 12, 24],
      }],
    });
  }

  if (!canReadStudents && !canReadAttendance && !canReadFinance && !canReadPayroll) {
    return <section className="workspace-card"><div className="workspace-empty"><span><FileSpreadsheet size={20}/></span><strong>Reports are restricted</strong><p>Your account does not have permission to view school reports.</p></div></section>;
  }

  return <div className="school-reports-workspace">
    {canReadStudents && <section className="workspace-card school-reports-card">
      <div className="workspace-card-heading"><div><span className="workspace-eyebrow">ENROLMENT</span><h2>Enrolment summary</h2><p>Active student enrolments grouped by class for the selected academic year.</p></div><button className="workspace-secondary" onClick={exportEnrolments} disabled={!enrolmentRows.length}><Download size={14}/> Export Excel</button></div>
      <div className="school-reports-filters"><label>Academic year<select value={enrolmentYearId} onChange={event => setEnrolmentYearId(event.target.value)}><option value="">All academic years</option>{years.map(year => <option key={year.id} value={year.id}>{year.name}</option>)}</select></label></div>
      <div className="school-reports-summary">
        <div><small>Active students</small><strong>{activeStudentCount}</strong></div>
        <div><small>Classes with enrolments</small><strong>{enrolmentRows.length}</strong></div>
        <div><small>Students with active enrolments</small><strong>{new Set(filteredEnrolments.map(item => item.student_id)).size}</strong></div>
      </div>
      {enrolmentRows.length ? <div className="workspace-table-wrap"><table className="school-reports-table"><thead><tr><th>CLASS</th><th>STREAM</th><th>ACTIVE ENROLMENTS</th></tr></thead><tbody>{enrolmentRows.map(item => <tr key={item.id}><td>{item.name}</td><td>{item.stream || "—"}</td><td><strong>{item.enrolmentCount}</strong></td></tr>)}</tbody></table></div>  : classes.length === 0 && filteredEnrolments.length > 0 ? <div className="workspace-empty"><span><FileSpreadsheet size={20}/></span><strong>Class breakdown unavailable</strong><p>Your account can view student counts, but class-level enrolment details require academic-read permission.</p></div> : <div className="workspace-empty"><span><FileSpreadsheet size={20}/></span><strong>No active enrolments found</strong><p>There are no active class enrolments for this academic year.</p></div>}
    </section>}
    {canReadPayroll && <section className="workspace-card school-reports-card">
      <div className="workspace-card-heading"><div><span className="workspace-eyebrow">PAYROLL</span><h2>Payroll summary</h2><p>Aggregated payroll runs and totals. Employee-level payslip details are not shown here.</p></div><button className="workspace-secondary" onClick={exportPayroll} disabled={!payrollRows.length || payrollLoading}><Download size={14}/> Export Excel</button></div>
      <form className="school-reports-filters school-reports-attendance-filters" onSubmit={event => { event.preventDefault(); void loadPayroll(); }}>
        <label>From date<input type="date" value={payrollFromDate} max={payrollToDate} onChange={event => setPayrollFromDate(event.target.value)} required/></label>
        <label>To date<input type="date" value={payrollToDate} min={payrollFromDate} onChange={event => setPayrollToDate(event.target.value)} required/></label>
        <button className="workspace-primary" type="submit" disabled={payrollLoading}>{payrollLoading ? "Generating…" : "Generate report"}</button>
      </form>
      {payrollError && <div className="workspace-error"><AlertCircle size={16}/>{payrollError}</div>}
      {payrollLoading && <div className="workspace-loading"><LoaderCircle size={17}/> Generating payroll report…</div>}
      {payrollLoaded && !payrollLoading && <>
        <div className="school-reports-summary">
          <div><small>Payroll runs</small><strong>{payrollRows.length}</strong></div>
          <div><small>Paid runs</small><strong>{paidPayrollRunCount}</strong></div>
          {payrollTotals.map(total => <div key={total.currency}><small>{total.currency} net pay in paid runs</small><strong>{total.net.toLocaleString("en-MW",{minimumFractionDigits:2,maximumFractionDigits:2})}</strong></div>)}
        </div>
        {payrollRows.length ? <div className="workspace-table-wrap"><table className="school-reports-table"><thead><tr><th>PERIOD</th><th>STATUS</th><th>CURRENCY</th><th>EMPLOYEES</th><th>GROSS</th><th>EMPLOYEE DEDUCTIONS</th><th>EMPLOYER CONTRIBUTIONS</th><th>NET PAY</th></tr></thead><tbody>{payrollRows.map(row => <tr key={`${row.period_start}-${row.run_status}`}><td>{dateLabel(row.period_start)} – {dateLabel(row.period_end)}</td><td>{row.run_status}</td><td>{row.currency}</td><td>{row.employee_count}</td><td>{row.total_gross.toLocaleString("en-MW",{minimumFractionDigits:2,maximumFractionDigits:2})}</td><td>{row.total_employee_deductions.toLocaleString("en-MW",{minimumFractionDigits:2,maximumFractionDigits:2})}</td><td>{row.total_employer_contributions.toLocaleString("en-MW",{minimumFractionDigits:2,maximumFractionDigits:2})}</td><td>{row.total_net.toLocaleString("en-MW",{minimumFractionDigits:2,maximumFractionDigits:2})}</td></tr>)}</tbody></table></div> : <div className="workspace-empty"><span><FileSpreadsheet size={20}/></span><strong>No payroll runs found</strong><p>No payroll runs were recorded for the selected period.</p></div>}
      </>}
      <p className="school-reports-note">Payroll totals are school-recorded run snapshots. Marking a run paid records a payment reference; EduManager does not transfer money or calculate PAYE automatically.</p>
    </section>}
    {canReadFinance && <section className="workspace-card school-reports-card">
      <div className="workspace-card-heading"><div><span className="workspace-eyebrow">FINANCE</span><h2>Fee collection report</h2><p>Recorded receipts grouped by date, currency and payment method. Reversed receipts are shown separately.</p></div><button className="workspace-secondary" onClick={exportFinance} disabled={!financeRows.length || financeLoading}><Download size={14}/> Export Excel</button></div>
      <form className="school-reports-filters school-reports-attendance-filters" onSubmit={event => { event.preventDefault(); void loadFinance(); }}>
        <label>From date<input type="date" value={financeFromDate} max={financeToDate} onChange={event => setFinanceFromDate(event.target.value)} required/></label>
        <label>To date<input type="date" value={financeToDate} min={financeFromDate} onChange={event => setFinanceToDate(event.target.value)} required/></label>
        <button className="workspace-primary" type="submit" disabled={financeLoading}>{financeLoading ? "Generating…" : "Generate report"}</button>
      </form>
      {financeError && <div className="workspace-error"><AlertCircle size={16}/>{financeError}</div>}
      {financeLoading && <div className="workspace-loading"><LoaderCircle size={17}/> Generating fee collection report…</div>}
      {financeLoaded && !financeLoading && <div className="school-reports-attendance-results">
        {financeTotals.length ? <div className="school-reports-summary">{financeTotals.map(total => <div key={total.currency}><small>{total.currency} confirmed collections</small><strong>{total.confirmedAmount.toLocaleString("en-MW",{minimumFractionDigits:2,maximumFractionDigits:2})}</strong><small>{total.confirmedCount} receipts · {total.reversedCount} reversed ({total.reversedAmount.toLocaleString("en-MW",{minimumFractionDigits:2,maximumFractionDigits:2})} reversed)</small></div>)}</div> : <div className="workspace-empty"><span><FileSpreadsheet size={20}/></span><strong>No fee payments found</strong><p>No recorded payments were found for the selected date range.</p></div>}
        {financeRows.length > 0 && <div className="workspace-table-wrap"><table className="school-reports-table"><thead><tr><th>DATE</th><th>CURRENCY</th><th>METHOD</th><th>CONFIRMED</th><th>CONFIRMED AMOUNT</th><th>REVERSED</th><th>REVERSED AMOUNT</th></tr></thead><tbody>{financeRows.map((row,index) => <tr key={`${row.payment_date}-${row.currency_code}-${row.payment_method}-${index}`}><td>{dateLabel(row.payment_date)}</td><td>{row.currency_code}</td><td>{row.payment_method.replace("_"," ")}</td><td>{row.confirmed_count}</td><td>{row.confirmed_amount.toLocaleString("en-MW",{minimumFractionDigits:2,maximumFractionDigits:2})}</td><td>{row.reversed_count}</td><td>{row.reversed_amount.toLocaleString("en-MW",{minimumFractionDigits:2,maximumFractionDigits:2})}</td></tr>)}</tbody></table></div>}
      </div>}
      <p className="school-reports-note">Confirmed here means recorded as confirmed in EduManager by the school. This is not a bank reconciliation, mobile-money settlement report or proof of a refund.</p>
    </section>}
    {canReadAttendance && <section className="workspace-card school-reports-card">
      <div className="workspace-card-heading"><div><span className="workspace-eyebrow">ATTENDANCE</span><h2>Student attendance report</h2><p>Daily attendance totals from submitted class registers. Draft registers are excluded.</p></div><button className="workspace-secondary" onClick={exportAttendance} disabled={!attendanceRows.length}><Download size={14}/> Export Excel</button></div>
      <form className="school-reports-filters school-reports-attendance-filters" onSubmit={event => { event.preventDefault(); void loadAttendance(); }}>
        <label>Class<select value={attendanceClassId} onChange={event => setAttendanceClassId(event.target.value)} required><option value="">Select a class</option>{classes.filter(item => item.status === "active").map(item => <option key={item.id} value={item.id}>{item.name}{item.stream ? ` · ${item.stream}` : ""}</option>)}</select></label>
        <label>From date<input type="date" value={fromDate} max={toDate} onChange={event => setFromDate(event.target.value)} required/></label>
        <label>To date<input type="date" value={toDate} min={fromDate} onChange={event => setToDate(event.target.value)} required/></label>
        <button className="workspace-primary" type="submit" disabled={attendanceLoading || !attendanceClassId}>{attendanceLoading ? "Generating…" : "Generate report"}</button>
      </form>
      {attendanceError && <div className="workspace-error"><AlertCircle size={16}/>{attendanceError}</div>}
      {attendanceLoading && <div className="workspace-loading"><LoaderCircle size={17}/> Generating attendance report…</div>}
      {attendanceLoaded && !attendanceLoading && <div className="school-reports-attendance-results">
        <div className="school-reports-summary">
          <div><small>Submitted sessions</small><strong>{attendanceRows.length}</strong></div>
          <div><small>Students recorded</small><strong>{recorded}</strong></div>
          <div><small>Present share</small><strong>{presentShare.toFixed(1)}%</strong></div>
        </div>
        <div className="school-reports-attendance-breakdown"><span>Present <strong>{present}</strong></span><span>Absent <strong>{absent}</strong></span><span>Late <strong>{late}</strong></span><span>Excused <strong>{excused}</strong></span></div>
        {attendanceRows.length ? <div className="workspace-table-wrap"><table className="school-reports-table"><thead><tr><th>DATE</th><th>SESSION</th><th>RECORDED</th><th>PRESENT</th><th>ABSENT</th><th>LATE</th><th>EXCUSED</th></tr></thead><tbody>{attendanceRows.map(row => <tr key={row.attendance_date}><td>{dateLabel(row.attendance_date)}</td><td>{row.session_status}</td><td>{row.total_students}</td><td>{row.present_count}</td><td>{row.absent_count}</td><td>{row.late_count}</td><td>{row.excused_count}</td></tr>)}</tbody></table></div> : <div className="workspace-empty"><span><FileSpreadsheet size={20}/></span><strong>No submitted registers found</strong><p>No attendance registers were submitted for the selected class and date range.</p></div>}
      </div>}
    </section>}
    <p className="school-reports-note">These reports summarise recorded school data. The attendance "present share" is the proportion marked present; late and excused statuses are shown separately rather than silently counted as present.</p>
  </div>;
}
