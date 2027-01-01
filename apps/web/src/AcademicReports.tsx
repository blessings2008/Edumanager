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
    for (const entry of group) {
      const position = group.findIndex(candidate => candidate.percentage === entry.percentage) + 1;
      ranks.set(entry.studentId, { position, classSize: group.length });
    }
  }
  return ranks;
}

function pdfSafe(value: string) {
  const punctuation: Record<string, string> = {
    "—": "-", "–": "-", "−": "-", "‘": "'", "’": "'", "“": '"', "”": '"',
    "…": "...", "•": "-", "·": "-", " ": " ",
  };
  const normalized = value.normalize("NFKD").replace(/[\\u2010-\\u2015\\u2212\\u2018\\u2019\\u201c\\u201d\\u2026\\u2022\\u00b7\\u00a0]/g, char => punctuation[char] ?? " ");
  return normalized.replace(/[^\\x20-\\x7E]/g, "").replace(/\\\\/g, "\\\\\\\\").replace(/\\(/g, "\\\\(").replace(/\\)/g, "\\\\)");
}
function wrapPdfLines(value: string, maxChars = 34, maxLines = 2) {
  const words = value.trim().split(/\\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? line + " " + word : word;
    if (next.length <= maxChars) line = next;
    else {
      if (line) lines.push(line);
      line = word.length > maxChars ? word.slice(0, maxChars) : word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.join(" ").length < value.trim().length && lines.length) {
    lines[lines.length - 1] = lines[lines.length - 1].replace(/[. ]+$/, "") + "...";
  }
  return lines;
}
function reportCardMetrics(rows: TranscriptRow[]) {
  const scored = rows.filter(row => row.score_status === "scored" && row.marks !== null && row.total_marks > 0);
  const marks = scored.reduce((sum, row) => sum + (row.marks ?? 0), 0);
  const possible = scored.reduce((sum, row) => sum + row.total_marks, 0);
  return {
    scored: scored.length,
    total: rows.length,
    percentage: possible > 0 ? marks / possible * 100 : null,
    marks,
    possible,
    highest: scored.length ? Math.max(...scored.map(row => row.percentage ?? 0)) : null,
  };
}
function makeReportCardPdf(student: StudentOption, term: AcademicTerm, year: AcademicYear, rows: TranscriptRow[], schoolName: string, rank?: ClassRank | null) {
  const metrics = reportCardMetrics(rows);
  const className = [...new Set(rows.map(row => row.class_name + (row.stream ? " - " + row.stream : "")))].join(", ") || "Not recorded";
  const pageSize = 13;
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [" + Array.from({ length: pageCount }, (_, i) => (4 + i * 2) + " 0 R").join(" ") + "] /Count " + pageCount + " >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const text = (x: number, y: number, size: number, value: string, color = "0.10 0.16 0.24") =>
    "BT /F1 " + size + " Tf " + color + " rg 1 0 0 1 " + x + " " + y + " Tm (" + pdfSafe(value) + ") Tj ET";
  const rect = (x: number, y: number, w: number, h: number, color: string) =>
    color + " rg " + x + " " + y + " " + w + " " + h + " re f";
  const rule = (x: number, y: number, w: number, color = "0.83 0.87 0.91") =>
    color + " RG 0.6 w " + x + " " + y + " m " + (x + w) + " " + y + " l S";
  const clipped = (value: string, max: number) => value.length > max ? value.slice(0, max - 1) + "…" : value;
  for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
    const commands: string[] = [];
    commands.push(rect(0, 742, 595, 100, "0.07 0.13 0.23"));
    commands.push(rect(0, 738, 595, 4, "0.12 0.72 0.82"));
    commands.push(rect(38, 774, 42, 42, "0.10 0.72 0.82"));
    const schoolMark = (schoolName.trim().split(/\\s+/).slice(0, 2).map(part => part[0]).join("") || "S").toUpperCase();
    commands.push(text(48, 789, 13, schoolMark, "1 1 1"));
    commands.push(text(88, 802, 15, clipped(schoolName || "SCHOOL REPORT", 48), "1 1 1"));
    commands.push(text(88, 782, 9, "OFFICIAL ACADEMIC RECORD", "0.72 0.83 0.91"));
    commands.push(text(38, 712, 19, "STUDENT REPORT CARD"));
    commands.push(text(38, 694, 10, year.name + "  |  " + term.name, "0.27 0.39 0.51"));
    commands.push(rect(38, 612, 519, 62, "0.94 0.96 0.98"));
    commands.push(text(52, 650, 8, "STUDENT NAME", "0.35 0.43 0.52"));
    commands.push(text(52, 632, 12, clipped(displayStudent(student), 48)));
    commands.push(text(330, 650, 8, "STUDENT ID", "0.35 0.43 0.52"));
    commands.push(text(330, 632, 11, clipped(student.student_id_number, 28)));
    commands.push(text(52, 620, 8, "ADMISSION: " + clipped(student.admission_number, 25), "0.27 0.39 0.51"));
    commands.push(text(330, 620, 8, "CLASS: " + clipped(className, 32), "0.27 0.39 0.51"));
    if (pageIndex === 0) {
      const cards = [
        { x: 38, label: "OVERALL SCORE", value: metrics.percentage === null ? "N/A" : metrics.percentage.toFixed(1) + "%" },
        { x: 214, label: "ASSESSMENTS SCORED", value: String(metrics.scored) + " / " + String(metrics.total) },
        { x: 390, label: "CLASS POSITION", value: rank ? rank.position + " of " + rank.classSize : "Not ranked" },
      ];
      for (const card of cards) {
        commands.push(rect(card.x, 548, 167, 48, "0.91 0.95 0.97"));
        commands.push(text(card.x + 12, 578, 7, card.label, "0.30 0.42 0.54"));
        commands.push(text(card.x + 12, 558, 15, card.value, "0.05 0.34 0.48"));
      }
    }
    commands.push(text(38, 526, 11, "SUBJECT PERFORMANCE"));
    commands.push(rect(38, 500, 519, 19, "0.08 0.20 0.32"));
    const columns = [48, 145, 252, 320, 382, 435];
    ["SUBJECT", "ASSESSMENT", "MARKS", "SCORE", "GRADE", "TEACHER NOTES"].forEach((label, i) => {
      commands.push(text(columns[i], 507, 7, label, "1 1 1"));
    });
    const pageRows = rows.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize);
    let y = 480;
    pageRows.forEach((row, index) => {
      if (index % 2 === 1) commands.push(rect(38, y - 7, 519, 25, "0.96 0.97 0.98"));
      commands.push(text(48, y + 2, 7.5, clipped(row.subject_name, 16)));
      commands.push(text(145, y + 2, 7.5, clipped(row.assessment_title, 17)));
      commands.push(text(252, y + 2, 7.5, row.score_status === "scored" ? (row.marks ?? 0) + "/" + row.total_marks : clipped(row.score_status, 10)));
      commands.push(text(320, y + 2, 7.5, row.percentage === null ? "—" : row.percentage.toFixed(1) + "%"));
      commands.push(text(382, y + 2, 7.5, clipped(row.grade_code || "—", 8)));
      wrapPdfLines(row.remarks || "—").forEach((line, lineIndex) => {
        commands.push(text(435, y + 6 - lineIndex * 9, 6.5, line));
      });
      commands.push(rule(38, y - 8, 519, "0.88 0.90 0.93"));
      y -= 27;
    });
    if (pageIndex === pageCount - 1) {
      const bottom = Math.max(110, y - 18);
      commands.push(text(38, bottom, 10, "ACADEMIC SUMMARY"));
      commands.push(text(38, bottom - 17, 8, metrics.percentage === null
        ? "No scored results are available for an overall percentage."
        : "Weighted overall score: " + metrics.marks.toFixed(1) + " / " + metrics.possible.toFixed(1) + " (" + metrics.percentage.toFixed(1) + "%)."));
      if (metrics.percentage !== null) {
        commands.push(rect(38, bottom - 39, 300, 9, "0.88 0.91 0.94"));
        commands.push(rect(38, bottom - 39, 300 * Math.max(0, Math.min(100, metrics.percentage)) / 100, 9, "0.08 0.64 0.75"));
      }
      commands.push(text(38, 70, 7, "Absent and exempt results are excluded from the overall score and class ranking.", "0.35 0.43 0.52"));
      commands.push(text(38, 56, 7, "Teacher remarks are shown against each assessment where provided. Please contact the school for clarification.", "0.35 0.43 0.52"));
      commands.push(rule(38, 42, 519));
      commands.push(text(38, 28, 7, "SCHOOL AUTHORISED SIGNATURE", "0.35 0.43 0.52"));
      commands.push(rule(220, 34, 120, "0.55 0.61 0.68"));
      commands.push(text(380, 28, 7, "DATE: __________________", "0.35 0.43 0.52"));
    }
    commands.push(text(500, 20, 7, "Page " + (pageIndex + 1) + " of " + pageCount, "0.35 0.43 0.52"));
    const stream = commands.join("\n");
    const pageObject = 4 + pageIndex * 2;
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents " + (pageObject + 1) + " 0 R >>");
    objects.push("<< /Length " + new TextEncoder().encode(stream).length + " >>\nstream\n" + stream + "\nendstream");
  }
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
function makeReportCardHtml(student: StudentOption, term: AcademicTerm, year: AcademicYear, rows: TranscriptRow[], schoolName: string, rank?: ClassRank | null) {
  const metrics = reportCardMetrics(rows);
  const className = [...new Set(rows.map(row => row.class_name + (row.stream ? " · " + row.stream : "")))].join(", ") || "Not recorded";
  const esc = (value: string) => value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] ?? char));
  const resultRows = rows.map(row => {
    const percent = row.percentage === null ? "—" : row.percentage.toFixed(1) + "%";
    return "<tr><td><strong>" + esc(row.subject_name) + "</strong></td><td>" + esc(row.assessment_title) + "</td><td>" + esc(row.score_status === "scored" ? (row.marks ?? 0) + " / " + row.total_marks : row.score_status) + "</td><td><strong>" + percent + "</strong></td><td>" + esc(row.grade_code || "—") + "</td><td>" + esc(row.remarks || "—") + "</td></tr>";
  }).join("");
  const score = metrics.percentage === null ? "Not available" : metrics.percentage.toFixed(1) + "%";
  return "<!doctype html><html><head><meta charset='utf-8'><title>Report card - " + esc(displayStudent(student)) + "</title><style>" +
    "@page{size:A4;margin:14mm}*{box-sizing:border-box}body{font:11px Arial,sans-serif;color:#18283a;margin:0;background:#fff}header{background:#102238;color:#fff;padding:22px 25px;border-bottom:5px solid #20b8d0}header .eyebrow{font-size:9px;letter-spacing:2px;color:#a8c4d6;font-weight:bold}header h1{font-size:22px;margin:8px 0 4px;color:#fff}header p{margin:0;color:#d1e0eb}.school{font-size:15px;font-weight:bold}.meta{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:18px 0}.meta div,.metric{background:#f0f4f7;border:1px solid #dce4eb;border-radius:7px;padding:11px}.meta label,.metric label{display:block;font-size:8px;letter-spacing:1px;color:#63768a;font-weight:bold;margin-bottom:5px}.meta strong{font-size:11px}.metrics{display:grid;grid-template-columns:repeat(3,1fr);gap:9px;margin:14px 0}.metric strong{font-size:17px;color:#0d5771}.section{font-size:11px;letter-spacing:1px;font-weight:bold;margin:20px 0 8px;color:#173b57}.results{width:100%;border-collapse:collapse;font-size:9px}.results th{background:#17344f;color:#fff;text-align:left;padding:9px 7px}.results td{padding:8px 7px;border-bottom:1px solid #dce4eb;vertical-align:top}.results tbody tr:nth-child(even){background:#f6f8fa}.results tr{break-inside:avoid}.progress{height:8px;background:#e1e8ed;border-radius:10px;overflow:hidden;margin-top:8px}.progress span{display:block;height:100%;background:#16a6bd}.summary{margin-top:15px;padding:12px;background:#f0f6f8;border-left:4px solid #16a6bd}.signature{display:grid;grid-template-columns:1fr 1fr;gap:50px;margin-top:42px}.signature div{border-top:1px solid #8493a1;padding-top:7px;font-size:8px;color:#53677b}.foot{border-top:1px solid #dce4eb;margin-top:24px;padding-top:8px;font-size:8px;color:#6a7b8d}@media print{body{print-color-adjust:exact;-webkit-print-color-adjust:exact}.no-print{display:none!important}header{break-inside:avoid}.results thead{display:table-header-group}.results tr{break-inside:avoid}}" +
    "</style></head><body><header><div class='eyebrow'>OFFICIAL ACADEMIC RECORD</div><div class='school'>" + esc(schoolName || "School report") + "</div><h1>Student report card</h1><p>" + esc(year.name + " · " + term.name) + "</p></header>" +
    "<div class='meta'><div><label>STUDENT NAME</label><strong>" + esc(displayStudent(student)) + "</strong></div><div><label>STUDENT ID</label><strong>" + esc(student.student_id_number) + "</strong></div><div><label>ADMISSION NUMBER</label><strong>" + esc(student.admission_number) + "</strong></div><div><label>CLASS / STREAM</label><strong>" + esc(className) + "</strong></div></div>" +
    "<div class='metrics'><div class='metric'><label>OVERALL SCORE</label><strong>" + score + "</strong></div><div class='metric'><label>ASSESSMENTS SCORED</label><strong>" + metrics.scored + " / " + metrics.total + "</strong></div><div class='metric'><label>CLASS POSITION</label><strong>" + (rank ? rank.position + " of " + rank.classSize : "Not ranked") + "</strong></div></div>" +
    "<div class='section'>SUBJECT PERFORMANCE</div><table class='results'><thead><tr><th>Subject</th><th>Assessment</th><th>Marks</th><th>Score</th><th>Grade</th><th>Teacher remarks</th></tr></thead><tbody>" + resultRows + "</tbody></table>" +
    "<div class='summary'><strong>Academic summary</strong><p>" + (metrics.percentage === null ? "No scored results are available for an overall percentage." : "Weighted overall score: " + metrics.marks.toFixed(1) + " / " + metrics.possible.toFixed(1) + " (" + metrics.percentage.toFixed(1) + "%).") + "</p>" +
    (metrics.percentage === null ? "" : "<div class='progress'><span style='width:" + Math.max(0, Math.min(100, metrics.percentage)) + "%'></span></div>") +
    "<p>Absent and exempt results are excluded from the overall score and class ranking.</p></div><div class='signature'><div>School authorised signature</div><div>Date</div></div><div class='foot'>Generated by EduManager · Please contact the school for clarification of any result or remark.</div>" +
    "<div class='no-print' style='margin-top:20px'><button onclick='window.print()'>Print / Save as PDF</button></div></body></html>";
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

export default function AcademicReports({ schoolId, schoolName, students, years, terms, canRead, onOpenStudent }: {
  schoolId: string; schoolName: string; students: StudentOption[]; years: AcademicYear[]; terms: AcademicTerm[]; canRead: boolean;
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
    doc.open();
    doc.write(makeReportCardHtml(selectedStudent, term, year, rows, schoolName, rank));
    doc.close();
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
        files.push({ name: safeId + "-report-card.pdf", data: makeReportCardPdf(item.student, term, year, item.rows, schoolName, ranks.get(item.student.id) ?? null) });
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
