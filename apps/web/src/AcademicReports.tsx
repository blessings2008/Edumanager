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



type ClassRank = { position: number; classSize: number };
function calculateClassRanks(records: { studentId: string; rows: TranscriptRow[] }[]) {
  const byClass = new Map<string, { studentId: string; percentage: number }[]>();
  for (const record of records) {
    const classId = record.rows[0]?.class_id;
    if (!classId) continue;
    const scored = record.rows.filter(row => row.class_id === classId && row.score_status === "scored"
      && row.marks !== null && Number.isFinite(row.marks) && Number.isFinite(row.total_marks) && row.total_marks > 0);
    const totalMarks = scored.reduce((sum, row) => sum + (row.marks ?? 0), 0);
    const totalPossible = scored.reduce((sum, row) => sum + row.total_marks, 0);
    if (totalPossible <= 0) continue;
    const percentage = Math.round((totalMarks / totalPossible) * 10000) / 100;
    const group = byClass.get(classId) ?? [];
    group.push({ studentId: record.studentId, percentage });
    byClass.set(classId, group);
  }
  const ranks = new Map<string, ClassRank>();
  for (const group of byClass.values()) {
    group.sort((a, b) => b.percentage - a.percentage);
    group.forEach((entry, index) => {
      const position = group.findIndex(candidate => candidate.percentage === entry.percentage) + 1;
      ranks.set(entry.studentId, { position, classSize: group.length });
    });
  }
  return ranks;
}

function pdfSafe(value: string) {
  return value.normalize("NFKD").replace(/[^\x20-\x7E]/g, "").replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}
function makeReportCardPdf(student: StudentOption, term: AcademicTerm, year: AcademicYear, rows: TranscriptRow[], rank?: ClassRank | null) {
  const sourceLines = [
    "STUDENT REPORT CARD", year.name + " - " + term.name, "",
    "Student: " + displayStudent(student), "Student ID: " + student.student_id_number,
    "Admission number: " + student.admission_number,
    "Class: " + [...new Set(rows.map(row => row.class_name + (row.stream ? " - " + row.stream : "")))].join(", "),
    "Class position: " + (rank ? rank.position + " of " + rank.classSize : "Not ranked - no scored results"),
    "", "SUBJECT | ASSESSMENT | RESULT | % | GRADE",
    ...rows.map(row => row.subject_name + " | " + row.assessment_title + " | " + (row.score_status === "scored" ? row.marks + "/" + row.total_marks : row.score_status) + " | " + (row.percentage === null ? "-" : row.percentage.toFixed(1) + "%") + " | " + (row.grade_code || "-")),
    "", "Teacher remarks:",
    ...rows.filter(row => row.remarks).map(row => row.subject_name + ": " + row.remarks),
    "", "Overall percentage is calculated from total scored marks divided by total possible marks. Absent and exempt results are excluded from ranking.",
  ];
  const lines = sourceLines.flatMap(line => {
    if (!line) return [""];
    const words = line.split(/\s+/);
    const wrapped: string[] = [];
    let current = "";
    words.forEach(word => {
      const next = current ? current + " " + word : word;
      if (next.length > 88 && current) { wrapped.push(current); current = word; }
      else current = next;
    });
    if (current) wrapped.push(current);
    return wrapped;
  });
  const pageLines: string[][] = [];
  for (let i = 0; i < lines.length; i += 48) pageLines.push(lines.slice(i, i + 48));
  const pageCount = Math.max(1, pageLines.length);
  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [" + Array.from({ length: pageCount }, (_, i) => (4 + i * 2) + " 0 R").join(" ") + "] /Count " + pageCount + " >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  pageLines.forEach((page, index) => {
    const pageObject = 4 + index * 2;
    const contentObject = pageObject + 1;
    const commands = ["BT", "/F1 10 Tf", "50 790 Td", "14 TL"];
    page.forEach((line, lineIndex) => {
      if (lineIndex) commands.push("T*");
      commands.push("(" + pdfSafe(line) + ") Tj");
    });
    commands.push("ET");
    const stream = commands.join("\n");
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents " + contentObject + " 0 R >>");
    objects.push("<< /Length " + new TextEncoder().encode(stream).length + " >>\nstream\n" + stream + "\nendstream");
  });
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(new TextEncoder().encode(pdf).length);
    pdf += (index + 1) + " 0 obj\n" + object + "\nendobj\n";
  });
  const xref = new TextEncoder().encode(pdf).length;
  pdf += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
  offsets.slice(1).forEach(offset => { pdf += String(offset).padStart(10, "0") + " 00000 n \n"; });
  pdf += "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF";
  return new TextEncoder().encode(pdf);
}
function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function makeZip(files: { name: string; data: Uint8Array }[]) {
  const encoder = new TextEncoder();
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const w16 = (view: DataView, at: number, value: number) => view.setUint16(at, value, true);
  const w32 = (view: DataView, at: number, value: number) => view.setUint32(at, value, true);
  for (const file of files) {
    const name = encoder.encode(file.name);
    const crc = crc32(file.data);
    const header = new Uint8Array(30 + name.length);
    const hv = new DataView(header.buffer);
    w32(hv, 0, 0x04034b50); w16(hv, 4, 20); w16(hv, 6, 0x0800);
    w16(hv, 8, 0); w32(hv, 14, crc); w32(hv, 18, file.data.length); w32(hv, 22, file.data.length);
    w16(hv, 26, name.length); header.set(name, 30);
    local.push(header, file.data);
    const record = new Uint8Array(46 + name.length);
    const rv = new DataView(record.buffer);
    w32(rv, 0, 0x02014b50); w16(rv, 4, 20); w16(rv, 6, 20); w16(rv, 8, 0x0800);
    w16(rv, 10, 0); w32(rv, 16, crc); w32(rv, 20, file.data.length); w32(rv, 24, file.data.length);
    w16(rv, 28, name.length); w32(rv, 42, offset); record.set(name, 46);
    central.push(record);
    offset += header.length + file.data.length;
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  w32(ev, 0, 0x06054b50); w16(ev, 8, files.length); w16(ev, 10, files.length);
  w32(ev, 12, centralSize); w32(ev, 16, offset);
  const all = [...local, ...central, end];
  const output = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let cursor = 0;
  all.forEach(part => { output.set(part, cursor); cursor += part.length; });
  return output;
}

export default function AcademicReports({ schoolId, students, years, terms, canRead, onOpenStudent }: {
  schoolId: string; students: StudentOption[]; years: AcademicYear[]; terms: AcademicTerm[]; canRead: boolean;
  onOpenStudent?: (studentId: string) => void;
}) {
  const [studentId, setStudentId] = useState("");
  const [yearId, setYearId] = useState("");
  const [termId, setTermId] = useState("");
  const [rows, setRows] = useState<TranscriptRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [bulkExporting, setBulkExporting] = useState(false);
  const [bulkProgress, setBulkProgress] = useState("");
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
  const exportReportCard = async () => {
    if (!selectedStudent || !termId || !rows.length || loading) return;
    const term = terms.find(t => t.id === termId);
    const year = years.find(y => y.id === term?.academic_year_id);
    if (!term || !year) return;
    const page = window.open("", "_blank");
    if (!page) { setError("Allow pop-ups to open the report card for printing or saving as PDF."); return; }
    const doc = page.document;
    doc.body.textContent = "Preparing report card and calculating class position…";
    const cohort: { studentId: string; rows: TranscriptRow[] }[] = [];
    let cohortLoadFailed = false;
    if (supabase) {
      for (const student of students.filter(item => item.status === "active")) {
        const { data, error: queryError } = await supabase.rpc("get_student_academic_transcript", {
          p_school_id: schoolId, p_student_id: student.id,
          p_academic_year_id: term.academic_year_id, p_term_id: termId,
        });
        if (queryError || !Array.isArray(data) || !data.every(parseTranscriptRow)) {
          cohortLoadFailed = true;
        } else if (data.length) {
          cohort.push({ studentId: student.id, rows: data as TranscriptRow[] });
        }
      }
    }
    const rank = cohortLoadFailed ? null : calculateClassRanks(cohort).get(selectedStudent.id) ?? null;
    doc.body.textContent = "";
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
    add("p", "Class position: " + (rank ? rank.position + " of " + rank.classSize : "Not ranked - no scored results"));
    add("p", "Ranking uses overall percentage (total scored marks divided by total possible marks); absent and exempt results are excluded. Equal percentages share a position.");
    page.focus();
  };


  const exportAllReportCards = async () => {
    if (!supabase || !termId || bulkExporting) return;
    const term = terms.find(item => item.id === termId);
    const year = years.find(item => item.id === term?.academic_year_id);
    if (!term || !year) return;
    const eligible = students.filter(student => student.status === "active");
    if (!eligible.length) { setError("There are no active students to export."); return; }
    setBulkExporting(true); setError(""); setBulkProgress("Preparing " + eligible.length + " student records…");
    const files: { name: string; data: Uint8Array }[] = [];
    const failures: string[] = [];
    const reportRows: { student: StudentOption; rows: TranscriptRow[] }[] = [];
    try {
      for (let index = 0; index < eligible.length; index++) {
        const student = eligible[index];
        setBulkProgress("Preparing report card " + (index + 1) + " of " + eligible.length + ": " + displayStudent(student));
        const { data, error: rpcError } = await supabase.rpc("get_student_academic_transcript", {
          p_school_id: schoolId, p_student_id: student.id,
          p_academic_year_id: term.academic_year_id, p_term_id: termId,
        });
        if (rpcError || !Array.isArray(data) || !data.every(parseTranscriptRow)) {
          failures.push(displayStudent(student)); continue;
        }
        const studentRows = data as TranscriptRow[];
        if (!studentRows.length) continue;
        reportRows.push({ student, rows: studentRows });
      }
      const ranks = failures.length ? new Map<string, ClassRank>() : calculateClassRanks(reportRows.map(item => ({ studentId: item.student.id, rows: item.rows })));
      for (const item of reportRows) {
        const safeId = (item.student.student_id_number || item.student.admission_number || item.student.id).replace(/[^a-zA-Z0-9_-]/g, "_");
        files.push({ name: safeId + "-report-card.pdf", data: makeReportCardPdf(item.student, term, year, item.rows, ranks.get(item.student.id) ?? null) });
      }
      if (!files.length) {
        setError(failures.length ? "No report cards were exported. " + failures.length + " student records could not be loaded." : "No published results were found for this term.");
        return;
      }
      const zip = makeZip(files);
      const url = URL.createObjectURL(new Blob([zip.buffer as ArrayBuffer], { type: "application/zip" }));
      const link = document.createElement("a");
      link.href = url; link.download = "report-cards-" + year.name.replace(/[^a-zA-Z0-9_-]/g, "_") + "-" + term.name.replace(/[^a-zA-Z0-9_-]/g, "_") + ".zip";
      document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
      setBulkProgress(files.length + " report cards exported" + (failures.length ? "; " + failures.length + " records could not be loaded" : "") + ".");
    } catch {
      setError("The bulk report-card export failed. Please retry after checking your connection.");
    } finally {
      setBulkExporting(false);
    }
  };

  const scoredCount = rows.filter(row => row.score_status === "scored").length;
  const statusCount = rows.length - scoredCount;

  if (!canRead) return <section className="workspace-card"><div className="workspace-empty"><span><Search size={20}/></span><strong>Academic reports are restricted</strong><p>Your account does not have academic-read permission.</p></div></section>;

  return <div className="academic-reports-workspace">
    <section className="workspace-card academic-reports-card">
      <div className="workspace-card-heading">
        <div><span className="workspace-eyebrow">ACADEMIC RECORDS</span><h2>Student transcript</h2><p>A consolidated record of published assessment outcomes across academic years and terms.</p></div>
        <button className="workspace-secondary" onClick={exportReportCard} disabled={!termId || !rows.length || loading}>Print report card / PDF</button>
        <button className="workspace-secondary" onClick={() => void exportAllReportCards()} disabled={!termId || bulkExporting}><Download size={14}/> {bulkExporting ? "Preparing ZIP…" : "All report cards (ZIP)"}</button>
        <button className="workspace-secondary" onClick={exportTranscript} disabled={!rows.length || loading}><Download size={14}/> Export Excel</button>
      </div>
      <div className="academic-reports-filters">
        <label>Student<Select value={studentId} onChange={event => setStudentId(event.target.value)}><option value="">Select a student</option>{students.map(student => <option key={student.id} value={student.id}>{displayStudent(student)} · {student.student_id_number}</option>)}</Select></label>
        <label>Academic year<Select value={yearId} onChange={event => { setYearId(event.target.value); setTermId(""); }}><option value="">All academic years</option>{years.map(year => <option key={year.id} value={year.id}>{year.name}</option>)}</Select></label>
        <label>Term<Select value={termId} onChange={event => setTermId(event.target.value)}><option value="">All terms</option>{availableTerms.map(term => <option key={term.id} value={term.id}>{term.name}</option>)}</Select></label>
      </div>
      <p className="academic-reports-note">Select a term to print an individual report card or export available student report cards as a ZIP of PDF files.</p>
      {bulkProgress && <p className="academic-reports-note" role="status">{bulkProgress}</p>}
      {selectedStudent && <div className="academic-reports-student"><div><small>STUDENT</small><strong>{displayStudent(selectedStudent)}</strong></div><div><small>STUDENT ID</small><strong>{selectedStudent.student_id_number}</strong></div><div><small>ADMISSION NUMBER</small><strong>{selectedStudent.admission_number}</strong></div><div><small>STATUS</small><strong>{selectedStudent.status}</strong></div>{onOpenStudent && <button type="button" className="workspace-secondary" onClick={() => onOpenStudent(selectedStudent.id)}>Open student profile</button>}</div>}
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
