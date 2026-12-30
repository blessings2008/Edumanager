import { useMemo, useRef, useState } from "react";
import { Download, FileSpreadsheet, Upload } from "lucide-react";
import { supabase } from "./supabase";
import { readSheet } from "read-excel-file/browser";

type SchoolClass = { id: string; name: string; stream: string | null; academic_year_id?: string };
type AcademicYear = { id: string; name: string; status: string };
type Student = { first_name: string; last_name: string; date_of_birth: string | null; student_phone?: string | null; student_email?: string | null };
type Row = Record<string, string>;
type PreviewRow = { line: number; values: Row; errors: string[]; classId: string; yearId: string; imported?: boolean; registrationError?: string };

const REQUIRED_HEADERS = ["first_name", "last_name", "admission_date", "class_name", "academic_year"] as const;

const HEADERS = [
  "first_name", "last_name", "other_names", "date_of_birth", "admission_date", "sex", "nationality",
  "district", "traditional_authority", "village", "residential_address", "student_phone", "student_email",
  "previous_school", "guardian_1_name", "guardian_1_relationship", "guardian_1_phone", "guardian_1_email",
  "guardian_2_name", "guardian_2_relationship", "guardian_2_phone", "guardian_2_email", "class_name", "class_stream", "academic_year",
] as const;

function parseCsv(source: string): string[][] {
  const input = source.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [], value = "", quoted = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (char === '"' && quoted && input[i + 1] === '"') { value += '"'; i++; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { row.push(value); value = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && input[i + 1] === "\n") i++;
      row.push(value); value = "";
      if (row.some(cell => cell.trim())) rows.push(row);
      row = [];
    } else value += char;
  }
  row.push(value);
  if (row.some(cell => cell.trim())) rows.push(row);
  if (quoted) throw new Error("The CSV contains an unfinished quoted field. Check the file and try again.");
  return rows;
}

async function readSpreadsheet(file: File): Promise<string[][]> {
  if (file.name.toLowerCase().endsWith(".csv")) return parseCsv(await file.text());
  if (file.name.toLowerCase().endsWith(".xlsx")) {
    const sheet = await readSheet(file, { worker: false });
    return sheet.map(row => row.map(cell => {
      if (cell instanceof Date && !Number.isNaN(cell.getTime())) {
        const year = cell.getUTCFullYear();
        const month = String(cell.getUTCMonth() + 1).padStart(2, "0");
        const day = String(cell.getUTCDate()).padStart(2, "0");
        return `${year}-${month}-${day}`;
      }
      return cell === null || cell === undefined ? "" : String(cell).trim();
    }));
  }
  throw new Error("Please upload an Excel .xlsx workbook or a CSV UTF-8 file.");
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function downloadTemplate() {
  const example = [
    "Aisha", "Banda", "Grace", "", "2027-01-12", "Female", "Malawian", "Ntcheu", "", "Boma",
    "Ntcheu", "", "", "Example Primary School", "John Banda", "Father", "+265...", "", "", "", "", "",
    "Standard 1", "", "2027",
  ];
  const quote = (v: string) => '"' + v.replace(/"/g, '""') + '"';
  const csv = "\uFEFF" + [HEADERS.join(","), example.map(quote).join(",")].join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url; link.download = "edumanager-student-import-template.csv"; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function StudentBulkImport({ schoolId, classes, years, students, onImported }: {
  schoolId: string; classes: SchoolClass[]; years: AcademicYear[]; students: Student[]; onImported: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [result, setResult] = useState<{ imported: number; failed: number; skipped: number; recovered: number } | null>(null);

  const validCount = useMemo(() => rows.filter(row => !row.errors.length && !row.imported).length, [rows]);
  const invalidCount = rows.filter(row => row.errors.length > 0).length;

  async function chooseFile(file?: File) {
    setError(""); setResult(null); setRows([]); setFileName("");
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { setError("The file is larger than 2 MB. Split it into smaller files and import them separately."); return; }
    if (!/\.(csv|xlsx)$/i.test(file.name)) { setError("Please upload an Excel .xlsx workbook or a CSV UTF-8 file."); return; }
    try {
      const parsed = await readSpreadsheet(file);
      if (parsed.length < 2) throw new Error("The file has no student rows yet.");
      const headers = parsed[0].map(value => value.trim().toLowerCase());
      const duplicates = headers.filter((header, index) => headers.indexOf(header) !== index);
      if (duplicates.length) throw new Error("The file contains duplicate column headings: " + [...new Set(duplicates)].join(", "));
      const missing = REQUIRED_HEADERS.filter(header => !headers.includes(header));
      if (missing.length) throw new Error("Missing columns: " + missing.join(", "));
      if (parsed.length - 1 > 500) throw new Error("This import contains more than 500 students. Split it into batches of 500 or fewer.");
      const seen = new Set<string>();
      const preview = parsed.slice(1).map((cells, index) => {
        const values: Row = Object.fromEntries(HEADERS.map(header => [header, ""]));
        headers.forEach((header, column) => { if (header in values) values[header] = (cells[column] ?? "").trim(); });
        const errors: string[] = [];
        if (!values.first_name) errors.push("First name is required");
        if (!values.last_name) errors.push("Last name is required");
        if (!isCalendarDate(values.admission_date)) errors.push("Admission date must be a valid YYYY-MM-DD date");
        if (values.sex) {
          const sexValues = ["Female", "Male", "Prefer not to say"];
          const normalizedSex = sexValues.find(option => option.toLowerCase() === values.sex.toLowerCase());
          if (normalizedSex) values.sex = normalizedSex;
          else errors.push("Sex must be Female, Male, or Prefer not to say");
        }
        if (values.date_of_birth && !isCalendarDate(values.date_of_birth)) errors.push("Date of birth must be a valid YYYY-MM-DD date");
        if (isCalendarDate(values.date_of_birth) && isCalendarDate(values.admission_date) && values.date_of_birth > values.admission_date) errors.push("Date of birth cannot be after admission date");
        for (const key of ["student_email", "guardian_1_email", "guardian_2_email"]) {
          if (values[key] && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values[key])) errors.push(key.replaceAll("_", " ") + " is invalid");
        }
        const year = years.find(item => item.name.toLowerCase() === values.academic_year.toLowerCase() && item.status === "active");
        if (!year) errors.push("Academic year must match an active year");
        const matchingClasses = classes.filter(item => item.name.toLowerCase() === values.class_name.toLowerCase()
          && (!item.academic_year_id || item.academic_year_id === year?.id) && (!year || item.academic_year_id === year.id)
          && (!values.class_stream || (item.stream ?? "").toLowerCase() === values.class_stream.toLowerCase()));
        const schoolClass = matchingClasses.length === 1 ? matchingClasses[0] : undefined;
        if (!matchingClasses.length) errors.push("Class does not match the selected academic year");
        else if (matchingClasses.length > 1) errors.push("Add class_stream to identify the correct class stream");
        const normalizedPhone = (value: string) => value.replace(/\\D/g, "");
        const normalizedEmail = (value: string) => value.trim().toLowerCase();
        const identityDetail = values.date_of_birth
          ? "dob:" + values.date_of_birth
          : values.student_phone
            ? "phone:" + normalizedPhone(values.student_phone)
            : values.student_email
              ? "email:" + normalizedEmail(values.student_email)
              : "";
        const duplicateKey = identityDetail
          ? [values.first_name.toLowerCase(), values.last_name.toLowerCase(), identityDetail].join("|")
          : "";
        if (duplicateKey && seen.has(duplicateKey)) errors.push("Duplicate student row in this file");
        if (duplicateKey) seen.add(duplicateKey);
        const existing = students.some(student => {
          const sameName = student.first_name.toLowerCase() === values.first_name.toLowerCase()
            && student.last_name.toLowerCase() === values.last_name.toLowerCase();
          if (!sameName) return false;
          const sameDateOfBirth = Boolean(values.date_of_birth && student.date_of_birth
            && student.date_of_birth === values.date_of_birth);
          const samePhone = Boolean(values.student_phone && student.student_phone
            && normalizedPhone(student.student_phone) === normalizedPhone(values.student_phone));
          const sameEmail = Boolean(values.student_email && student.student_email
            && normalizedEmail(student.student_email) === normalizedEmail(values.student_email));
          return sameDateOfBirth || samePhone || sameEmail;
        });
        if (existing) errors.push("Possible duplicate of an existing student (matching name and date of birth or contact detail)");
        return { line: index + 2, values, errors, classId: schoolClass?.id ?? "", yearId: year?.id ?? "" };
      });
      setRows(preview); setFileName(file.name);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The file could not be read.");
    }
  }

  async function importRows() {
    if (!supabase || busy || !rows.length || !validCount) return;
    setBusy(true); setError(""); setResult(null);
    const pending = rows.filter(row => !row.errors.length && !row.imported);
    setProgress({ done: 0, total: pending.length });
    let imported = 0, failed = 0, recovered = 0;
    for (let index = 0; index < pending.length; index++) {
      const row = pending[index], value = (key: string) => row.values[key] || "";
      const studentPayload = {
        first_name: row.values.first_name,
        last_name: row.values.last_name,
        other_names: value("other_names"),
        date_of_birth: value("date_of_birth"),
        admission_date: value("admission_date"),
        sex: value("sex"),
        nationality: value("nationality"),
        district: value("district"),
        traditional_authority: value("traditional_authority"),
        village: value("village"),
        residential_address: value("residential_address"),
        student_phone: value("student_phone"),
        student_email: value("student_email"),
        previous_school: value("previous_school"),
        guardian_1_name: value("guardian_1_name"),
        guardian_1_relationship: value("guardian_1_relationship"),
        guardian_1_phone: value("guardian_1_phone"),
        guardian_1_email: value("guardian_1_email"),
        guardian_2_name: value("guardian_2_name"),
        guardian_2_relationship: value("guardian_2_relationship"),
        guardian_2_phone: value("guardian_2_phone"),
        guardian_2_email: value("guardian_2_email"),
        class_id: row.classId,
        academic_year_id: row.yearId,
      };
      let rpcError: { message: string } | null = null;
      let alreadyRegistered = false;
      try {
        const response = await supabase.rpc("register_student_import_row", {
          p_school_id: schoolId,
          p_student: studentPayload,
        });
        rpcError = response.error;
        alreadyRegistered = Boolean(response.data && typeof response.data === "object"
          && "already_registered" in response.data && response.data.already_registered);
      } catch (cause) {
        rpcError = { message: cause instanceof Error ? cause.message : "Registration request failed" };
      }
      if (rpcError) {
        failed++;
        row.registrationError = rpcError.message || "Registration failed";
      } else {
        imported++;
        if (alreadyRegistered) recovered++;
        row.registrationError = alreadyRegistered ? "Recovered safely from an earlier attempt; no duplicate was created" : undefined;
      }
      setProgress({ done: index + 1, total: pending.length });
      setRows(current => current.map(item => item.line === row.line
        ? { ...item, errors: [...row.errors], imported: !rpcError, registrationError: row.registrationError }
        : item));
    }
    setBusy(false); setResult({ imported, failed, skipped: invalidCount, recovered });
    if (imported) onImported();
  }

  return <details className="workspace-bulk-import">
    <summary><FileSpreadsheet size={16} /> Import students from Excel or CSV</summary>
    <div className="workspace-bulk-import-body">
      <p>Use the template to prepare student and guardian details in Excel. Required columns: <strong>first_name, last_name, admission_date, class_name, academic_year</strong>. Add class_stream when class names repeat. Save as <strong>.xlsx</strong> or <strong>CSV UTF-8</strong>, then preview it before importing.</p>
      <button type="button" className="workspace-secondary" onClick={downloadTemplate}><Download size={14} /> Download import template</button>
      <input ref={fileRef} type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={event => { void chooseFile(event.target.files?.[0]); event.currentTarget.value = ""; }} />
      <button type="button" className="workspace-secondary" disabled={busy} onClick={() => fileRef.current?.click()}><Upload size={14} /> Choose Excel / CSV file</button>
      {fileName && <span className="workspace-muted">{fileName}</span>}
      {error && <p className="workspace-form-error" role="alert">{error}</p>}
      {rows.length > 0 && <>
        <p className="workspace-muted">{rows.length} rows · {validCount} ready · {invalidCount} need attention. You can import ready rows while correcting the others. No records are created until you select Import.</p>
        <div className="workspace-table-wrap"><table className="workspace-table"><thead><tr><th>Line</th><th>Student</th><th>Class / year</th><th>Validation</th></tr></thead><tbody>
          {rows.slice(0, 30).map(row => <tr key={row.line}><td>{row.line}</td><td>{[row.values.first_name,row.values.other_names,row.values.last_name].filter(Boolean).join(" ")}</td><td>{row.values.class_name} · {row.values.academic_year}</td><td>{row.imported ? row.registrationError ?? "Imported" : row.errors.length ? row.errors.join("; ") : row.registrationError ?? "Ready"}</td></tr>)}
        </tbody></table></div>
        {rows.length > 30 && <p className="workspace-muted">Showing first 30 rows. All {rows.length} rows are validated.</p>}
        <button type="button" className="workspace-primary compact" disabled={busy || !validCount} onClick={() => void importRows()}>{busy ? "Importing…" : `Import ${validCount} students`}</button>
        {busy && <p role="status">Imported {progress.done} of {progress.total} rows…</p>}
        {result && <p role="status">Import finished: {result.imported} registered or safely recovered ({result.recovered} recovered from an earlier attempt), {result.failed} registration failures, {result.skipped} skipped because of validation. Imported rows are locked in this preview. Failed rows remain retryable; the server records each successful row atomically so retrying after a timeout cannot create a second student.</p>}
      </>}
    </div>
  </details>;
}
