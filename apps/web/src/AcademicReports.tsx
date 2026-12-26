import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WorkspaceContentSkeleton } from "./Skeleton";
import { AlertCircle, Download, FileSpreadsheet, Search } from "lucide-react";
import { supabase } from "./supabase";
import { downloadExcelReport } from "./excel-export";
import "./academic-reports.css";
import { Select } from "./SearchableSelect";

type StudentOption = {
  id: string; student_id_number: string; admission_number: string;
  first_name: string; last_name: string; other_names: string | null; status: string;
};
type AcademicYear = { id: string; name: string; status: string; starts_on: string | null };
type AcademicTerm = { id: string; name: string; academic_year_id: string; starts_on: string | null; ends_on: string | null };
type TranscriptRow = {
  academic_year_id: string; academic_year_name: string; academic_year_start: string | null;
  term_id: string; term_name: string; term_start: string | null; term_end: string | null;
  class_id: string; class_name: string; stream: string | null;
  subject_id: string; subject_code: string; subject_name: string;
  assessment_id: string; assessment_title: string; assessment_type: string;
  assessment_date: string; total_marks: number; score_status: string;
  marks: number | null; percentage: number | null; grade_code: string | null;
  remarks: string | null; published_at: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function displayStudent(student: StudentOption) {
  return [student.first_name, student.other_names, student.last_name].filter(Boolean).join(" ");
}
function dateLabel(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("en-MW", { timeZone: "Africa/Blantyre", dateStyle: "medium" }).format(date);
}
function parseTranscriptRow(value: unknown): value is TranscriptRow {
  return isRecord(value)
    && typeof value.academic_year_id === "string" && typeof value.academic_year_name === "string"
    && typeof value.term_id === "string" && typeof value.term_name === "string"
    && typeof value.class_id === "string" && typeof value.class_name === "string"
    && typeof value.subject_id === "string" && typeof value.subject_code === "string"
    && typeof value.subject_name === "string" && typeof value.assessment_id === "string"
    && typeof value.assessment_title === "string" && typeof value.assessment_type === "string"
    && typeof value.assessment_date === "string" && typeof value.total_marks === "number"
    && typeof value.score_status === "string"
    && (typeof value.marks === "number" || value.marks === null)
    && (typeof value.percentage === "number" || value.percentage === null)
    && (typeof value.grade_code === "string" || value.grade_code === null)
    && (typeof value.remarks === "string" || value.remarks === null)
    && typeof value.published_at === "string";
}

export default function AcademicReports({ schoolId, students, years, terms, canRead }: {
  schoolId: string; students: StudentOption[]; years: AcademicYear[]; terms: AcademicTerm[]; canRead: boolean;
}) {
  const [studentId, setStudentId] = useState("");
  const [yearId, setYearId] = useState("");
  const [termId, setTermId] = useState("");
  const [rows, setRows] = useState<TranscriptRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestVersion = useRef(0);
  const selectedStudent = students.find(student => student.id === studentId) ?? null;
  const availableTerms = useMemo(
    () => terms.filter(term => !yearId || term.academic_year_id === yearId),
    [terms, yearId],
  );

  const loadTranscript = useCallback(async () => {
    const version = ++requestVersion.current;
    if (!studentId) {
      setRows([]); setError(""); setLoading(false);
      return;
    }
    if (!supabase) {
      setError("Secure academic records are unavailable."); setRows([]); setLoading(false);
      return;
    }
    setLoading(true); setError(""); setRows([]);
    try {
      const { data, error: queryError } = await supabase.rpc("get_student_academic_transcript", {
        p_school_id: schoolId,
        p_student_id: studentId,
        p_academic_year_id: yearId || null,
        p_term_id: termId || null,
      });
      if (version !== requestVersion.current) return;
      if (queryError) {
        setError("The academic transcript could not be loaded. Check your school access and try again.");
        setRows([]);
      } else if (!Array.isArray(data) || !data.every(parseTranscriptRow)) {
        setError("EduManager received an incomplete academic transcript.");
        setRows([]);
      } else {
        setRows(data as TranscriptRow[]);
      }
    } catch {
      if (version === requestVersion.current) {
        setError("The academic transcript could not be loaded. Check your connection and try again.");
        setRows([]);
      }
    } finally {
      if (version === requestVersion.current) setLoading(false);
    }
  }, [schoolId, studentId, yearId, termId]);

  useEffect(() => { void loadTranscript(); return () => { requestVersion.current += 1; }; }, [loadTranscript]);

  const exportTranscript = () => {
    if (!selectedStudent || !rows.length) return;
    downloadExcelReport({
      fileName: `academic-transcript-${selectedStudent.student_id_number || selectedStudent.admission_number}`,
      title: "Student academic transcript",
      subtitle: `${displayStudent(selectedStudent)} · ${selectedStudent.student_id_number}`,
      sheets: [{
        name: "Published results",
        headers: ["Academic year", "Term", "Class", "Subject code", "Subject", "Assessment", "Type", "Date", "Result status", "Marks", "Total marks", "Percentage", "Grade", "Teacher remarks", "Published at"],
        rows: rows.map(row => [
          row.academic_year_name, row.term_name, `${row.class_name}${row.stream ? ` · ${row.stream}` : ""}`,
          row.subject_code, row.subject_name, row.assessment_title, row.assessment_type,
          row.assessment_date, row.score_status,
          row.marks ?? "", row.total_marks, row.percentage ?? "", row.grade_code ?? "",
          row.remarks ?? "", row.published_at,
        ]),
        widths: [16, 14, 20, 14, 24, 28, 16, 14, 14, 12, 14, 14, 10, 32, 24],
      }],
    });
  };

  // A report card is limited to a single term and published results.
  const exportReportCard = () => {
    if (!selectedStudent || !termId || !rows.length || loading) return;
    const term = terms.find(t => t.id === termId);
    const year = years.find(y => y.id === term?.academic_year_id);
    if (!term || !year) return;
    const page = window.open("", "_blank");
    if (!page) { setError("Allow pop-ups to open the report card for printing or saving as PDF."); return; }
    const doc = page.document;
    doc.title = `Report card - ${displayStudent(selectedStudent)}`;
    const style = doc.createElement("style");
    style.textContent = "body{font:14px Arial,sans-serif;color:#172536;margin:32px}h1{margin-bottom:4px}p{line-height:1.5}table{width:100%;border-collapse:collapse;margin-top:20px}th,td{border:1px solid #b8c2ce;padding:8px;text-align:left}th{background:#eef2f6}tr{break-inside:avoid}.actions{margin-bottom:20px}@media print{.actions{display:none}body{margin:12mm}thead{display:table-header-group}}";
    doc.head.appendChild(style);
    const add = (tag: string, content: string, parent: HTMLElement = doc.body) => {
      const element = doc.createElement(tag); element.textContent = content; parent.appendChild(element); return element;
    };
    const actions = add("div", ""); actions.className = "actions";
    const print = add("button", "Print / Save as PDF", actions);
    print.addEventListener("click", () => page.print());
    add("h1", "Student report card");
    add("p", `${year.name} · ${term.name}`);
    add("p", `Student: ${displayStudent(selectedStudent)}\nStudent ID: ${selectedStudent.student_id_number} · Admission: ${selectedStudent.admission_number}`);
    const classNames = [...new Set(rows.map(row => row.class_name + (row.stream ? " · " + row.stream : "")))];
    add("p", `Class: ${classNames.join(", ")}`);
    const table = doc.createElement("table"); doc.body.appendChild(table);
    const head = table.createTHead().insertRow();
    ["Subject", "Assessment", "Result", "Percentage", "Grade", "Remarks"].forEach(label => { const cell = doc.createElement("th"); cell.textContent = label; head.appendChild(cell); });
    const body = table.createTBody();
    rows.forEach(row => {
      const tr = body.insertRow();
      [row.subject_name, row.assessment_title, row.score_status === "scored" ? `${row.marks} / ${row.total_marks}` : row.score_status,
       row.percentage === null ? "—" : `${row.percentage.toFixed(1)}%`, row.grade_code || "—", row.remarks || "—"].forEach(value => { tr.insertCell().textContent = value; });
    });
    add("p", "Published assessment results only. No overall average or class position has been calculated.");
    page.focus();
  };

  const scoredCount = rows.filter(row => row.score_status === "scored").length;
  const statusCount = rows.length - scoredCount;

  if (!canRead) return <section className="workspace-card"><div className="workspace-empty"><span><Search size={20}/></span><strong>Academic reports are restricted</strong><p>Your account does not have academic-read permission.</p></div></section>;

  return <div className="academic-reports-workspace">
    <section className="workspace-card academic-reports-card">
      <div className="workspace-card-heading">
        <div><span className="workspace-eyebrow">ACADEMIC RECORDS</span><h2>Student transcript</h2><p>A consolidated record of published assessment outcomes across academic years and terms.</p></div>
        <button className="workspace-secondary" onClick={exportReportCard} disabled={!termId || !rows.length || loading}>Print report card / PDF</button>
        <button className="workspace-secondary" onClick={exportTranscript} disabled={!rows.length || loading}><Download size={14}/> Export Excel</button>
      </div>
      <div className="academic-reports-filters">
        <label>Student<Select value={studentId} onChange={event => setStudentId(event.target.value)}><option value="">Select a student</option>{students.map(student => <option key={student.id} value={student.id}>{displayStudent(student)} · {student.student_id_number}</option>)}</Select></label>
        <label>Academic year<Select value={yearId} onChange={event => { setYearId(event.target.value); setTermId(""); }}><option value="">All academic years</option>{years.map(year => <option key={year.id} value={year.id}>{year.name}</option>)}</Select></label>
        <label>Term<Select value={termId} onChange={event => setTermId(event.target.value)}><option value="">All terms</option>{availableTerms.map(term => <option key={term.id} value={term.id}>{term.name}</option>)}</Select></label>
      </div>
      <p className="academic-reports-note">Select a term to print or save a report card as PDF.</p>
      {selectedStudent && <div className="academic-reports-student"><div><small>STUDENT</small><strong>{displayStudent(selectedStudent)}</strong></div><div><small>STUDENT ID</small><strong>{selectedStudent.student_id_number}</strong></div><div><small>ADMISSION NUMBER</small><strong>{selectedStudent.admission_number}</strong></div><div><small>STATUS</small><strong>{selectedStudent.status}</strong></div></div>}
    </section>
    {error && <div className="workspace-error"><AlertCircle size={16}/>{error}</div>}
    {studentId && <section className="workspace-card academic-reports-card">
      <div className="academic-reports-summary">
        <div><small>Published assessments</small><strong>{rows.length}</strong></div>
        <div><small>Scored</small><strong>{scoredCount}</strong></div>
        <div><small>Absent / exempt</small><strong>{statusCount}</strong></div>
      </div>
      {loading ? <WorkspaceContentSkeleton />
        : rows.length ? <div className="workspace-table-wrap"><table className="academic-reports-table"><thead><tr><th>YEAR / TERM</th><th>SUBJECT</th><th>ASSESSMENT</th><th>DATE</th><th>RESULT</th><th>PERCENTAGE</th><th>GRADE</th><th>REMARKS</th></tr></thead><tbody>{rows.map(row => <tr key={row.assessment_id}><td><strong>{row.academic_year_name}</strong><small>{row.term_name}</small></td><td><strong>{row.subject_code}</strong><small>{row.subject_name}</small></td><td><strong>{row.assessment_title}</strong><small>{row.assessment_type}</small></td><td>{dateLabel(row.assessment_date)}</td><td>{row.score_status === "scored" ? `${row.marks} / ${row.total_marks}` : row.score_status}</td><td>{row.percentage === null ? "—" : `${row.percentage.toFixed(1)}%`}</td><td>{row.grade_code || "—"}</td><td>{row.remarks || "—"}</td></tr>)}</tbody></table></div>
        : <div className="workspace-empty"><span><FileSpreadsheet size={20}/></span><strong>No published results found</strong><p>Only published assessment results appear in this transcript. Draft assessments and unpublished marks are excluded.</p></div>}
      <p className="academic-reports-note">This transcript reports each published assessment separately. It does not calculate final term averages, subject weighting or class positions because no school-approved weighting policy is configured yet.</p>
    </section>}
    {!studentId && <section className="workspace-card academic-reports-empty"><FileSpreadsheet size={24}/><strong>Select a student to view their transcript</strong><p>Choose a student to retrieve published results across academic years and terms.</p></section>}
  </div>;
}
