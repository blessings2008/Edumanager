import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WorkspaceContentSkeleton } from "./Skeleton";
import type { FormEvent } from "react";
import { AlertCircle, CheckCircle2, CircleDollarSign, Download, FilePlus2, RefreshCw, ReceiptText, Wallet } from "lucide-react";
import { downloadExcelReport } from "./excel-export";
import "./finance-payment-actions.css";
import { Select } from "./SearchableSelect";

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");

type StudentOption = { id: string; student_id_number: string; first_name: string; last_name: string; other_names?: string | null };
type YearOption = { id: string; name: string; status: string };
type ClassOption = { id: string; name: string; academic_year_id?: string };
type EnrolmentOption = { id: string; student_id: string; class_id: string; academic_year_id: string; status: string };
type FeeCategory = { id: string; code: string; name: string; description: string; is_active: boolean };
type FeeStructure = { id: string; academic_year_id: string; class_id: string | null; category_id: string; name: string; amount: number; currency_code: string; due_date: string | null; is_mandatory: boolean; status: string };
type Invoice = {
  invoice_id: string; invoice_number: string; student_id: string; issue_date: string; due_date: string | null;
  currency_code: string; invoice_total: number; paid_total: number; outstanding_balance: number;
};
type DraftInvoice = { invoice_id: string; invoice_number: string; status: string; currency_code: string; studentName: string; amount: number };
type FeeAdjustment = { id: string; invoice_id: string; adjustment_type: string; amount: number; reason: string; status: string; created_at: string; review_note: string };
type FeePayment = { id: string; receipt_number: string; amount: number; currency_code: string; payment_method: string; status: string; payer_name: string; reference: string; notes: string; paid_at: string; created_at: string; reversal_reason: string; reversed_at: string | null };
type FeePaymentReceipt = {
  id: string; receiptNumber: string; amount: number; currencyCode: string; paymentMethod: string;
  status: string; payerName: string; reference: string; notes: string; paidAt: string; recordedAt: string;
  recordedBy: string; reversedAt: string | null; reversalReason: string;
  allocations: { invoiceId: string; invoiceNumber: string; studentId: string; studentName: string; amount: number }[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function formatMoney(amount: number, currency: string) {
  try { return new Intl.NumberFormat("en-MW", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount); }
  catch { return `${currency} ${amount.toLocaleString("en-MW")}`; }
}
function studentName(student?: StudentOption) {
  return student ? [student.first_name, student.other_names, student.last_name].filter(Boolean).join(" ") : "Student record";
}
function schoolToday() {
  const parts = new Intl.DateTimeFormat("en", { timeZone: "Africa/Blantyre", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export default function Finance({ schoolId, accessToken, canRead, canWrite, manualOnly = false, studentScopeId, students, years, classes, enrolments }: {
  schoolId: string; accessToken: string; canRead: boolean; canWrite: boolean; manualOnly?: boolean; studentScopeId?: string;
  students: StudentOption[]; years: YearOption[]; classes: ClassOption[]; enrolments: EnrolmentOption[];
}) {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [payments, setPayments] = useState<FeePayment[]>([]);
  const [paymentsLoading, setPaymentsLoading] = useState(false);
  const [paymentsError, setPaymentsError] = useState("");
  const [selectedReceipt, setSelectedReceipt] = useState<FeePaymentReceipt | null>(null);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptError, setReceiptError] = useState("");
  const [reversalPayment, setReversalPayment] = useState<FeePayment | null>(null);
  const [reversalReason, setReversalReason] = useState("");
  const receiptRequestVersion = useRef(0);
  const createFormRef = useRef<HTMLElement | null>(null);
  const activeFinanceScope = useRef({ schoolId, accessToken, canRead, studentScopeId });
  activeFinanceScope.current = { schoolId, accessToken, canRead, studentScopeId };
  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [invoiceFilter, setInvoiceFilter] = useState<"all" | "outstanding" | "paid" | "overdue">("all");
  const [loading, setLoading] = useState(true);
  const [categories, setCategories] = useState<FeeCategory[]>([]);
  const [structures, setStructures] = useState<FeeStructure[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [showFeeSetup, setShowFeeSetup] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  useEffect(() => { if (showCreate) createFormRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [showCreate]);
  const [draft, setDraft] = useState<DraftInvoice | null>(null);
  const [paymentInvoice, setPaymentInvoice] = useState<Invoice | null>(null);
  const [selectedStudent, setSelectedStudent] = useState(studentScopeId ?? "");
  const [selectedYear, setSelectedYear] = useState("");
  const [selectedStructureId, setSelectedStructureId] = useState("");
  const [categoryCode, setCategoryCode] = useState("");
  const [categoryName, setCategoryName] = useState("");
  const [categoryDescription, setCategoryDescription] = useState("");
  const [structureYear, setStructureYear] = useState("");
  const [structureClass, setStructureClass] = useState("");
  const [structureCategory, setStructureCategory] = useState("");
  const [structureName, setStructureName] = useState("");
  const [structureAmount, setStructureAmount] = useState("");
  const [structureDueDate, setStructureDueDate] = useState("");
  const [structureMandatory, setStructureMandatory] = useState(true);
  const [packageName, setPackageName] = useState("");
  const [packageYear, setPackageYear] = useState(years[0]?.id ?? "");
  const [packageClass, setPackageClass] = useState("");
  const [packageDueDate, setPackageDueDate] = useState("");
  const [packageItems, setPackageItems] = useState([{ categoryId: "", name: "", amount: "", isMandatory: true }]);
  const [description, setDescription] = useState("Tuition fees");
  const [amount, setAmount] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [notes, setNotes] = useState("");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [paymentDate, setPaymentDate] = useState(schoolToday());
  const [paymentNotes, setPaymentNotes] = useState("");
  const [payerName, setPayerName] = useState("");
  const [reference, setReference] = useState("");
  const [adjustments, setAdjustments] = useState<FeeAdjustment[]>([]);
  const [adjustmentsLoading, setAdjustmentsLoading] = useState(false);
  const [adjustmentType, setAdjustmentType] = useState("discount");
  const [adjustmentAmount, setAdjustmentAmount] = useState("");
  const [adjustmentReason, setAdjustmentReason] = useState("");

  useEffect(() => {
    receiptRequestVersion.current += 1;
    setSelectedReceipt(null); setReceiptError(""); setReceiptLoading(false);
    setReversalPayment(null); setReversalReason("");
    setInvoices([]); setPayments([]); setAdjustments([]); setCategories([]); setStructures([]);
    setLoading(canRead); setPaymentsLoading(canRead); setAdjustmentsLoading(canRead); setCatalogLoading(canRead);
    setLoadError(""); setPaymentsError(""); setCatalogError(""); setActionError(""); setNotice("");
  }, [schoolId, accessToken, canRead]);

  const activeYear = useMemo(() => years.find(year => year.status === "active") ?? years[0], [years]);
  const applicableStructures = useMemo(() => structures.filter(item => item.status === "active"
    && item.academic_year_id === selectedYear
    && (!item.class_id || enrolments.some(enrolment => enrolment.student_id === selectedStudent
      && enrolment.class_id === item.class_id && enrolment.academic_year_id === selectedYear && enrolment.status === "active"))),
  [structures, enrolments, selectedStudent, selectedYear]);

  const filteredInvoices = useMemo(() => {
    const query = invoiceSearch.trim().toLocaleLowerCase();
    const today = schoolToday();
    return invoices.filter(invoice => {
      const student = students.find(item => item.id === invoice.student_id);
      const matchesSearch = !query || [
        invoice.invoice_number, invoice.student_id,
        student?.student_id_number ?? "", studentName(student),
      ].some(value => value.toLocaleLowerCase().includes(query));
      if (studentScopeId && invoice.student_id !== studentScopeId) return false;
      if (!matchesSearch) return false;
      if (invoiceFilter === "outstanding" && invoice.outstanding_balance <= 0) return false;
      if (invoiceFilter === "paid" && invoice.outstanding_balance > 0) return false;
      if (invoiceFilter === "overdue" && (invoice.outstanding_balance <= 0 || !invoice.due_date || invoice.due_date >= today)) return false;
      return true;
    });
  }, [invoices, students, invoiceSearch, invoiceFilter, studentScopeId]);


  function exportInvoicesExcel() {
    if (!filteredInvoices.length) return;
    const rows = filteredInvoices.map(invoice => {
      const student = students.find(item => item.id === invoice.student_id);
      const status = invoice.outstanding_balance <= 0 ? "Paid"
        : invoice.due_date && invoice.due_date < schoolToday() ? "Overdue" : "Outstanding";
      return [invoice.invoice_number, studentName(student), student?.student_id_number ?? invoice.student_id,
        invoice.issue_date, invoice.due_date ?? "—", invoice.currency_code, Number(invoice.invoice_total),
        Number(invoice.paid_total), Number(invoice.outstanding_balance), status] as (string | number)[];
    });
    const currencies = [...new Set(filteredInvoices.map(item => item.currency_code))];
    const currency = currencies.length === 1 ? currencies[0] : "Mixed currencies";
    downloadExcelReport({
      fileName: `edumanager-invoices-${schoolToday()}.xlsx`,
      title: "Student invoice register",
      subtitle: `${filteredInvoices.length} invoices · ${currencies.length === 1 ? `Amounts in ${currency}` : "Multiple currencies; totals are intentionally not combined"}`,
      sheets: [{
        name: "Invoices",
        headers: ["Invoice number", "Student", "Student ID", "Issue date", "Due date", "Currency", "Total billed", "Paid", "Outstanding", "Status"],
        rows,
        widths: [20, 28, 20, 15, 15, 12, 17, 16, 17, 16],
        totals: currencies.length === 1 ? ["TOTALS", "", "", "", "", currency,
          filteredInvoices.reduce((sum, item) => sum + Number(item.invoice_total), 0),
          filteredInvoices.reduce((sum, item) => sum + Number(item.paid_total), 0),
          filteredInvoices.reduce((sum, item) => sum + Number(item.outstanding_balance), 0), ""]
          : ["TOTALS — currencies separate", "", "", "", "", "Mixed", "", "", "", ""],
      }],
    });
  }

  const loadInvoices = useCallback(async () => {
    const requestSchoolId = schoolId, requestAccessToken = accessToken, requestCanRead = canRead;
    if (!canRead) { setInvoices([]); setLoading(false); return; }
    setLoading(true); setLoadError("");
    try {
      const allInvoices: Invoice[] = [];
      let complete = false;
      for (let offset = 0; offset < 10000; offset += 100) {
        const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/invoices?limit=100&offset=${offset}`, {
          headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, cache: "no-store",
        });
        if (!response.ok) throw new Error(response.status === 403 ? "Your account does not have permission to view finance records." : "Finance records could not be loaded. Please try again.");
        const body: unknown = await response.json();
        if (!isRecord(body) || !Array.isArray(body.data)) throw new Error("The finance response was incomplete.");
        const parsed = body.data.filter((row): row is Invoice => isRecord(row)
          && typeof row.invoice_id === "string" && typeof row.invoice_number === "string"
          && typeof row.student_id === "string" && typeof row.currency_code === "string"
          && typeof row.invoice_total === "number" && typeof row.paid_total === "number"
          && typeof row.outstanding_balance === "number" && typeof row.issue_date === "string"
        ).map(row => ({
          invoice_id: row.invoice_id, invoice_number: row.invoice_number, student_id: row.student_id,
          issue_date: row.issue_date, due_date: typeof row.due_date === "string" ? row.due_date : null,
          currency_code: row.currency_code, invoice_total: row.invoice_total,
          paid_total: row.paid_total, outstanding_balance: row.outstanding_balance,
        }));
        if (parsed.length !== body.data.length) throw new Error("EduManager received an invalid finance record.");
        allInvoices.push(...parsed);
        if (body.data.length < 100) { complete = true; break; }
      }
      if (!complete) throw new Error("This school has more than 10,000 issued invoices. Please narrow the finance report before continuing.");
      if (activeFinanceScope.current.schoolId === requestSchoolId && activeFinanceScope.current.accessToken === requestAccessToken && activeFinanceScope.current.canRead === requestCanRead && activeFinanceScope.current.canRead === requestCanRead) setInvoices(allInvoices);
    } catch (error) {
      if (!(activeFinanceScope.current.schoolId === requestSchoolId && activeFinanceScope.current.accessToken === requestAccessToken && activeFinanceScope.current.canRead === requestCanRead)) return;
      setLoadError(error instanceof Error ? error.message : "Finance records could not be loaded.");
    } finally { if (activeFinanceScope.current.schoolId === requestSchoolId && activeFinanceScope.current.accessToken === requestAccessToken && activeFinanceScope.current.canRead === requestCanRead) setLoading(false); }
  }, [schoolId, accessToken, canRead]);

  useEffect(() => { void loadInvoices(); }, [loadInvoices]);

  const loadPayments = useCallback(async () => {
    const requestSchoolId = schoolId, requestAccessToken = accessToken, requestCanRead = canRead, requestStudentScopeId = studentScopeId;
    if (!canRead) { setPayments([]); setPaymentsLoading(false); return; }
    setPaymentsLoading(true); setPaymentsError("");
    try {
      const allPayments: FeePayment[] = [];
      let complete = false;
      for (let offset = 0; offset < 10000; offset += 100) {
        const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/payments?limit=100&offset=${offset}${studentScopeId ? `&studentId=${encodeURIComponent(studentScopeId)}` : ""}`, {
          headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, cache: "no-store",
        });
        if (!response.ok) throw new Error(response.status === 403 ? "Your account does not have permission to view payment records." : "Payment records could not be loaded.");
        const body: unknown = await response.json();
        if (!isRecord(body) || !Array.isArray(body.data)) throw new Error("The payment register response was incomplete.");
        const rows = body.data.filter((row): row is FeePayment => isRecord(row)
          && typeof row.id === "string" && typeof row.receipt_number === "string"
          && typeof row.amount === "number" && typeof row.currency_code === "string"
          && typeof row.payment_method === "string" && typeof row.status === "string"
          && typeof row.payer_name === "string" && typeof row.reference === "string"
          && typeof row.notes === "string" && typeof row.paid_at === "string"
          && typeof row.created_at === "string" && typeof row.reversal_reason === "string"
          && (typeof row.reversed_at === "string" || row.reversed_at === null));
        if (rows.length !== body.data.length) throw new Error("EduManager received an invalid payment record.");
        allPayments.push(...rows);
        if (body.data.length < 100) { complete = true; break; }
      }
      if (!complete) throw new Error("This school has more than 10,000 payment records. Please narrow the register before continuing.");
      if (activeFinanceScope.current.schoolId === requestSchoolId && activeFinanceScope.current.accessToken === requestAccessToken && activeFinanceScope.current.canRead === requestCanRead && activeFinanceScope.current.studentScopeId === requestStudentScopeId) setPayments(allPayments);
    } catch (error) {
      if (!(activeFinanceScope.current.schoolId === requestSchoolId && activeFinanceScope.current.accessToken === requestAccessToken && activeFinanceScope.current.canRead === requestCanRead && activeFinanceScope.current.studentScopeId === requestStudentScopeId)) return;
      setPaymentsError(error instanceof Error ? error.message : "Payment records could not be loaded.");
    } finally { if (activeFinanceScope.current.schoolId === requestSchoolId && activeFinanceScope.current.accessToken === requestAccessToken && activeFinanceScope.current.canRead === requestCanRead && activeFinanceScope.current.studentScopeId === requestStudentScopeId) setPaymentsLoading(false); }
  }, [schoolId, accessToken, canRead, studentScopeId]);

  useEffect(() => { void loadPayments(); }, [loadPayments]);

  const loadAdjustments = useCallback(async () => {
    const requestSchoolId = schoolId, requestAccessToken = accessToken, requestCanRead = canRead;
    if (manualOnly || !canRead) { setAdjustments([]); setAdjustmentsLoading(false); return; }
    setAdjustmentsLoading(true);
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/adjustments?limit=100&offset=0`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, cache: "no-store",
      });
      if (!response.ok) throw new Error("Fee adjustments could not be loaded.");
      const body: unknown = await response.json();
      if (!isRecord(body) || !Array.isArray(body.data)) throw new Error("The fee adjustment response was incomplete.");
      const rows = body.data.filter((row): row is FeeAdjustment => isRecord(row)
        && typeof row.id === "string" && typeof row.invoice_id === "string"
        && typeof row.adjustment_type === "string" && typeof row.amount === "number"
        && typeof row.reason === "string" && typeof row.status === "string"
        && typeof row.created_at === "string" && typeof row.review_note === "string");
      if (rows.length !== body.data.length) throw new Error("EduManager received an invalid fee adjustment.");
      if (activeFinanceScope.current.schoolId === requestSchoolId && activeFinanceScope.current.accessToken === requestAccessToken && activeFinanceScope.current.canRead === requestCanRead) setAdjustments(rows);
    } catch (error) {
      if (!(activeFinanceScope.current.schoolId === requestSchoolId && activeFinanceScope.current.accessToken === requestAccessToken && activeFinanceScope.current.canRead === requestCanRead)) return;
      setActionError(error instanceof Error ? error.message : "Fee adjustments could not be loaded.");
    } finally { if (activeFinanceScope.current.schoolId === requestSchoolId && activeFinanceScope.current.accessToken === requestAccessToken && activeFinanceScope.current.canRead === requestCanRead) setAdjustmentsLoading(false); }
  }, [schoolId, accessToken, canRead, manualOnly, studentScopeId]);

  useEffect(() => { void loadAdjustments(); }, [loadAdjustments]);

  const loadCatalog = useCallback(async () => {
    const requestSchoolId = schoolId, requestAccessToken = accessToken, requestCanRead = canRead;
    if (!canRead) { setCategories([]); setStructures([]); setCatalogLoading(false); return; }
    setCatalogLoading(true); setCatalogError("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/catalog`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, cache: "no-store",
      });
      if (!response.ok) throw new Error("Fee categories and structures could not be loaded.");
      const body: unknown = await response.json();
      if (!isRecord(body) || !isRecord(body.data) || !Array.isArray(body.data.categories) || !Array.isArray(body.data.structures)) {
        throw new Error("The fee setup response was incomplete.");
      }
      const nextCategories = body.data.categories.filter((row): row is FeeCategory => isRecord(row)
        && typeof row.id === "string" && typeof row.code === "string" && typeof row.name === "string"
        && typeof row.description === "string" && typeof row.is_active === "boolean");
      const nextStructures = body.data.structures.filter((row): row is FeeStructure => isRecord(row)
        && typeof row.id === "string" && typeof row.academic_year_id === "string"
        && (typeof row.class_id === "string" || row.class_id === null)
        && typeof row.category_id === "string" && typeof row.name === "string"
        && typeof row.amount === "number" && typeof row.currency_code === "string"
        && typeof row.is_mandatory === "boolean" && typeof row.status === "string"
        && (typeof row.due_date === "string" || row.due_date === null));
      if (nextCategories.length !== body.data.categories.length || nextStructures.length !== body.data.structures.length) {
        throw new Error("EduManager received invalid fee setup records.");
      }
      if (activeFinanceScope.current.schoolId === requestSchoolId && activeFinanceScope.current.accessToken === requestAccessToken && activeFinanceScope.current.canRead === requestCanRead) { setCategories(nextCategories); setStructures(nextStructures); }
    } catch (error) {
      if (!(activeFinanceScope.current.schoolId === requestSchoolId && activeFinanceScope.current.accessToken === requestAccessToken && activeFinanceScope.current.canRead === requestCanRead)) return;
      setCatalogError(error instanceof Error ? error.message : "Fee setup could not be loaded.");
    } finally { if (activeFinanceScope.current.schoolId === requestSchoolId && activeFinanceScope.current.accessToken === requestAccessToken && activeFinanceScope.current.canRead === requestCanRead) setCatalogLoading(false); }
  }, [schoolId, accessToken, canRead]);

  useEffect(() => { void loadCatalog(); }, [loadCatalog]);
  useEffect(() => {
    setSelectedStudent(studentScopeId ?? ""); setSelectedYear(activeYear?.id ?? ""); setSelectedStructureId(""); setStructureYear(activeYear?.id ?? ""); setStructureCategory(""); setDraft(null); setPaymentInvoice(null);
  }, [schoolId, activeYear?.id, studentScopeId]);

  const scopedInvoices = studentScopeId ? invoices.filter(invoice => invoice.student_id === studentScopeId) : invoices;
  const outstandingTotal = scopedInvoices.reduce((total, invoice) => total + invoice.outstanding_balance, 0);
  const paidTotal = scopedInvoices.reduce((total, invoice) => total + invoice.paid_total, 0);
  const currency = scopedInvoices[0]?.currency_code ?? structures[0]?.currency_code ?? "MWK";


  async function createCategory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setActionError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/categories`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ code: categoryCode.trim(), name: categoryName.trim(), description: categoryDescription.trim() }),
      });
      const body: unknown = await response.json();
      if (!response.ok || !isRecord(body) || !isRecord(body.data)) {
        throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The fee category could not be created.");
      }
      setNotice(`Fee category ${categoryName.trim()} created.`);
      setCategoryCode(""); setCategoryName(""); setCategoryDescription("");
      await loadCatalog();
    } catch (error) { setActionError(error instanceof Error ? error.message : "The fee category could not be created."); }
    finally { setBusy(false); }
  }

  async function createStructure(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setActionError(""); setNotice("");
    const parsedAmount = Number(structureAmount);
    if (!structureYear || !structureCategory || !structureName.trim() || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setBusy(false); setActionError("Complete the academic year, category, name and amount."); return;
    }
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/structures`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          academicYearId: structureYear, classId: structureClass || null, categoryId: structureCategory,
          name: structureName.trim(), amount: parsedAmount, dueDate: structureDueDate || null, isMandatory: structureMandatory,
        }),
      });
      const body: unknown = await response.json();
      if (!response.ok || !isRecord(body) || !isRecord(body.data)) {
        throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The fee structure could not be created.");
      }
      setNotice(`Fee structure ${structureName.trim()} created.`);
      setStructureName(""); setStructureAmount(""); setStructureDueDate("");
      await loadCatalog();
    } catch (error) { setActionError(error instanceof Error ? error.message : "The fee structure could not be created."); }
    finally { setBusy(false); }
  }

  async function createFeePackage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setActionError(""); setNotice("");
    const items = packageItems.map(item => ({
      categoryId: item.categoryId, name: item.name.trim(), amount: Number(item.amount), isMandatory: item.isMandatory,
    }));
    if (!packageYear || !packageName.trim() || !items.length
      || items.some(item => !item.categoryId || item.name.length < 2 || !Number.isFinite(item.amount) || item.amount <= 0)
      || !items.some(item => item.isMandatory)) {
      setBusy(false); setActionError("Complete the package details, add valid fee items, and mark at least one item mandatory."); return;
    }
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/packages`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          academicYearId: packageYear, classId: packageClass || null, name: packageName.trim(),
          dueDate: packageDueDate || null, items,
        }),
      });
      const body: unknown = await response.json();
      if (!response.ok || !isRecord(body) || !isRecord(body.data)) {
        throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The class fee package could not be created.");
      }
      const created = body.data;
      const invoiceCount = typeof created.invoice_count === "number" ? created.invoice_count : 0;
      setNotice(`Fee package created. EduManager generated ${invoiceCount} student invoice${invoiceCount === 1 ? "" : "s"}.`);
      setPackageName(""); setPackageDueDate("");
      setPackageItems([{ categoryId: "", name: "", amount: "", isMandatory: true }]);
      await Promise.all([loadCatalog(), loadInvoices()]);
    } catch (error) { setActionError(error instanceof Error ? error.message : "The class fee package could not be created."); }
    finally { setBusy(false); }
  }

  async function createDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setActionError(""); setNotice("");
    const parsedAmount = Number(amount);
    const selectedStructure = applicableStructures.find(structure => structure.id === selectedStructureId);
    if (!selectedStudent || !selectedYear || !description.trim() || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setBusy(false); setActionError("Complete the student, academic year, description and amount."); return;
    }
    if (selectedStructureId && !selectedStructure) {
      setBusy(false); setActionError("That fee structure does not apply to the student's active class placement in the selected academic year. Select a valid structure or use a manual fee line."); return;
    }
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/invoices`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          studentId: selectedStudent, academicYearId: selectedYear, dueDate: dueDate || null, notes,
          lines: [{ description: description.trim(), quantity: 1, unitAmount: parsedAmount, ...(selectedStructure ? { categoryId: selectedStructure.category_id, feeStructureId: selectedStructure.id } : {}) }],
        }),
      });
      const body: unknown = await response.json();
      if (!response.ok || !isRecord(body) || !isRecord(body.data)
        || typeof body.data.invoice_id !== "string" || typeof body.data.invoice_number !== "string") {
        throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The draft invoice could not be created.");
      }
      setDraft({ invoice_id: body.data.invoice_id, invoice_number: body.data.invoice_number, status: "draft", currency_code: typeof body.data.currency_code === "string" ? body.data.currency_code : currency, studentName: studentName(students.find(student => student.id === selectedStudent)), amount: parsedAmount });
      setNotice(`Draft ${body.data.invoice_number} created. Review it, then issue it when ready.`);
      setShowCreate(false); setAmount(""); setNotes(""); setSelectedStructureId("");
    } catch (error) { setActionError(error instanceof Error ? error.message : "The draft invoice could not be created."); }
    finally { setBusy(false); }
  }

  async function issueDraft() {
    if (!draft) return;
    setBusy(true); setActionError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/invoices/${encodeURIComponent(draft.invoice_id)}/issue`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The invoice could not be issued.");
      setNotice(`Invoice ${draft.invoice_number} has been issued.`); setDraft(null); await loadInvoices();
    } catch (error) { setActionError(error instanceof Error ? error.message : "The invoice could not be issued."); }
    finally { setBusy(false); }
  }

  async function createAdjustment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    setBusy(true); setActionError(""); setNotice("");
    const parsedAmount = Number(adjustmentAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || !adjustmentReason.trim()) {
      setBusy(false); setActionError("Enter a valid adjustment amount and reason."); return;
    }
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/invoices/${encodeURIComponent(draft.invoice_id)}/adjustments`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ adjustmentType, amount: parsedAmount, reason: adjustmentReason.trim() }),
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The adjustment could not be created.");
      setNotice("Fee adjustment submitted for review. It will affect the invoice only after approval.");
      setAdjustmentAmount(""); setAdjustmentReason("");
      await loadAdjustments();
    } catch (error) { setActionError(error instanceof Error ? error.message : "The adjustment could not be created."); }
    finally { setBusy(false); }
  }

  async function reviewAdjustment(adjustment: FeeAdjustment, decision: "approved" | "rejected") {
    setBusy(true); setActionError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/adjustments/${encodeURIComponent(adjustment.id)}/review`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ decision }),
      });
      const body: unknown = await response.json();
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The adjustment could not be reviewed.");
      setNotice(`Adjustment ${decision}.`);
      await Promise.all([loadAdjustments(), loadInvoices()]);
    } catch (error) { setActionError(error instanceof Error ? error.message : "The adjustment could not be reviewed."); }
    finally { setBusy(false); }
  }

  async function viewPaymentReceipt(payment: FeePayment) {
    const requestVersion = ++receiptRequestVersion.current;
    setReceiptLoading(true); setReceiptError(""); setSelectedReceipt(null);
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/payments/${encodeURIComponent(payment.id)}/receipt`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
        cache: "no-store",
      });
      const body: unknown = await response.json();
      if (!response.ok || !isRecord(body) || !isRecord(body.data) || !Array.isArray(body.data.allocations)) {
        throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "Receipt details could not be loaded.");
      }
      if (requestVersion === receiptRequestVersion.current) setSelectedReceipt(body.data as unknown as FeePaymentReceipt);
    } catch (error) {
      if (requestVersion === receiptRequestVersion.current) setReceiptError(error instanceof Error ? error.message : "Receipt details could not be loaded.");
    } finally { if (requestVersion === receiptRequestVersion.current) setReceiptLoading(false); }
  }

  async function submitPaymentReversal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reversalPayment) return;
    const reason = reversalReason.trim();
    if (reason.length < 3 || reason.length > 500) {
      setActionError("Enter a reversal reason between 3 and 500 characters.");
      return;
    }
    setBusy(true); setActionError(""); setNotice("");
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/payments/${encodeURIComponent(reversalPayment.id)}/reverse`, {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ reason }),
      });
      const body: unknown = await response.json();
      if (!response.ok || !isRecord(body) || !isRecord(body.data) || body.data.status !== "reversed") {
        throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The receipt could not be reversed.");
      }
      setNotice(`Receipt ${reversalPayment.receipt_number} reversed. The original record remains available for audit.`);
      setReversalPayment(null); setReversalReason("");
      await Promise.all([loadInvoices(), loadPayments()]);
      if (selectedReceipt?.id === reversalPayment.id) await viewPaymentReceipt({ ...reversalPayment, status: "reversed" });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The receipt could not be reversed.");
    } finally { setBusy(false); }
  }

  async function recordPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!paymentInvoice) return;
    setBusy(true); setActionError(""); setNotice("");
    const parsedAmount = Number(paymentAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > paymentInvoice.outstanding_balance) {
      setBusy(false); setActionError("Enter an amount greater than zero and no more than the outstanding balance."); return;
    }
    try {
      const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/payments`, {
        method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ invoiceId: paymentInvoice.invoice_id, amount: parsedAmount, paymentMethod, payerName, reference, paidAt: paymentDate || null, notes: paymentNotes }),
      });
      const body: unknown = await response.json();
      if (!response.ok || !isRecord(body) || !isRecord(body.data)) {
        throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "The payment could not be recorded.");
      }
      const receipt = typeof body.data.receipt_number === "string" ? body.data.receipt_number : "Receipt issued";
      setNotice(`Payment recorded successfully. Receipt: ${receipt}.`);
      setPaymentInvoice(null); setPaymentAmount(""); setPayerName(""); setReference(""); setPaymentDate(schoolToday()); setPaymentNotes("");
      await Promise.all([loadInvoices(), loadPayments()]);
    } catch (error) { setActionError(error instanceof Error ? error.message : "The payment could not be recorded."); }
    finally { setBusy(false); }
  }

  if (!canRead) return <section className="workspace-card"><div className="workspace-empty"><span><Wallet size={21} /></span><strong>Finance overview is restricted</strong><p>Your current school permissions do not include finance:read. Ask the school administrator to update your access.</p></div></section>;

  return <div className="finance-workspace">
    <div className="finance-summary-grid">
      <article className="workspace-card"><span><CircleDollarSign size={18} /></span><div><small>Outstanding balance</small><strong>{formatMoney(outstandingTotal, currency)}</strong></div></article>
      <article className="workspace-card"><span><Wallet size={18} /></span><div><small>Payments allocated</small><strong>{formatMoney(paidTotal, currency)}</strong></div></article>
      <article className="workspace-card"><span><ReceiptText size={18} /></span><div><small>Issued invoices</small><strong>{scopedInvoices.length}</strong></div></article>
    </div>

    {notice && <div className="finance-message finance-success"><CheckCircle2 size={16} />{notice}</div>}
    {actionError && <div className="finance-message finance-error"><AlertCircle size={16} />{actionError}</div>}
    {draft && <section className="workspace-card finance-draft-card"><div><span className="workspace-eyebrow">DRAFT READY</span><h2>{draft.invoice_number}</h2><p>{draft.studentName} · {formatMoney(draft.amount, draft.currency_code)}. {manualOnly ? "Review this invoice before issuing it." : "Add any required adjustments and review them before issuing this invoice."}</p></div>{!manualOnly && <form className="finance-form" onSubmit={createAdjustment}><label>Adjustment type<Select value={adjustmentType} onChange={event=>setAdjustmentType(event.target.value)}><option value="scholarship">Scholarship</option><option value="discount">Discount</option><option value="waiver">Waiver</option><option value="credit">Credit</option><option value="debit">Debit</option></Select></label><label>Adjustment amount<input required type="number" min="0.01" step="0.01" value={adjustmentAmount} onChange={event=>setAdjustmentAmount(event.target.value)}/></label><label>Reason<input required minLength={3} maxLength={500} value={adjustmentReason} onChange={event=>setAdjustmentReason(event.target.value)} placeholder="Explain why this adjustment is needed"/></label><div className="finance-form-actions"><button className="workspace-primary" type="submit" disabled={busy}>{busy?"Submitting…":"Submit adjustment for review"}</button></div></form>}<div className="finance-draft-actions"><button className="workspace-secondary" onClick={() => setDraft(null)} disabled={busy}>Keep as draft</button><button className="workspace-primary" onClick={() => void issueDraft()} disabled={busy || adjustments.some(a=>a.invoice_id===draft.invoice_id&&a.status==="pending")}>{busy ? "Issuing…" : "Issue invoice"}</button></div></section>}


    {!manualOnly && !studentScopeId && <section className="workspace-card finance-invoice-card">
      <div className="workspace-card-heading"><div><h2>Fee adjustments</h2><p>Scholarships, discounts, waivers, credits and debits require review before they affect an invoice.</p></div><button className="workspace-secondary" onClick={() => void loadAdjustments()} disabled={adjustmentsLoading}><RefreshCw size={14}/> Refresh</button></div>
      {adjustmentsLoading ? <WorkspaceContentSkeleton />
        : adjustments.length ? <div className="workspace-table-wrap"><table><thead><tr><th>INVOICE</th><th>TYPE</th><th>AMOUNT</th><th>REASON</th><th>STATUS</th><th>ACTION</th></tr></thead><tbody>{adjustments.map(adjustment => <tr key={adjustment.id}><td data-primary="true">{adjustment.invoice_id.slice(0,8).toUpperCase()}</td><td data-label="Type">{adjustment.adjustment_type.replaceAll("_"," ")}</td><td data-label="Amount">{formatMoney(adjustment.amount,currency)}</td><td data-label="Reason">{adjustment.reason}</td><td data-label="Status">{adjustment.status}</td><td>{canWrite && adjustment.status === "pending" && <div className="finance-heading-actions"><button className="finance-table-action" disabled={busy} onClick={() => void reviewAdjustment(adjustment,"approved")}>Approve</button><button className="finance-table-action" disabled={busy} onClick={() => void reviewAdjustment(adjustment,"rejected")}>Reject</button></div>}</td></tr>)}</tbody></table></div>
        : <div className="finance-empty-note">No fee adjustments have been submitted.</div>}
    </section>}

    {showFeeSetup && <section className="workspace-card finance-form-card">
      <div className="workspace-card-heading"><div><h2>Fee setup</h2><p>Create reusable categories and school or class-level fee structures</p></div><button className="workspace-secondary" onClick={() => setShowFeeSetup(false)}>Close</button></div>
      {catalogError && <div className="finance-message finance-error"><AlertCircle size={16} />{catalogError}</div>}
      {catalogLoading ? <WorkspaceContentSkeleton /> : <div className="finance-setup-grid">
        <div className="finance-setup-column">
          <h3>Fee categories</h3>
          {categories.length ? <ul className="finance-category-list">{categories.map(category => <li key={category.id}><span><strong>{category.name}</strong><small>{category.code} · {category.description || "No description"}</small></span><em>{category.is_active ? "Active" : "Inactive"}</em></li>)}</ul> : <p className="finance-empty-note">No fee categories yet.</p>}
          {canWrite && <form className="finance-form finance-single-column" onSubmit={createCategory}>
            <label>Category code<input required minLength={2} maxLength={32} pattern="[A-Za-z0-9_-]+" value={categoryCode} onChange={event => setCategoryCode(event.target.value)} placeholder="e.g. TUITION" /></label>
            <label>Category name<input required minLength={2} maxLength={100} value={categoryName} onChange={event => setCategoryName(event.target.value)} placeholder="e.g. Tuition fees" /></label>
            <label>Description (optional)<input maxLength={500} value={categoryDescription} onChange={event => setCategoryDescription(event.target.value)} /></label>
            <div className="finance-form-actions"><button className="workspace-primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Create category"}</button></div>
          </form>}
        </div>
        <div className="finance-setup-column">
          <h3>Fee structures</h3>
          {structures.length ? <ul className="finance-category-list">{structures.map(structure => <li key={structure.id}><span><strong>{structure.name}</strong><small>{years.find(year => year.id === structure.academic_year_id)?.name ?? "Academic year"} · {(structure.class_id ? classes.find(item => item.id === structure.class_id)?.name ?? "Class-specific" : "All classes")} · {categories.find(item => item.id === structure.category_id)?.name ?? "Category"}</small></span><em>{formatMoney(structure.amount, structure.currency_code)} · {structure.status}</em></li>)}</ul> : <p className="finance-empty-note">No fee structures yet.</p>}
          {canWrite && <form className="finance-form finance-single-column" onSubmit={createStructure}>
            <label>Academic year<Select required value={structureYear} onChange={event => setStructureYear(event.target.value)}><option value="">Select year</option>{years.filter(year => ["active", "planned"].includes(year.status)).map(year => <option key={year.id} value={year.id}>{year.name}</option>)}</Select></label>
            <label>Fee category<Select required value={structureCategory} onChange={event => setStructureCategory(event.target.value)}><option value="">Select category</option>{categories.filter(category => category.is_active).map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</Select></label>
            <label>Class (optional)<Select value={structureClass} onChange={event => setStructureClass(event.target.value)}><option value="">All classes</option>{classes.filter(item => !item.academic_year_id || item.academic_year_id === structureYear).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></label>
            <label>Structure name<input required minLength={2} maxLength={120} value={structureName} onChange={event => setStructureName(event.target.value)} placeholder="e.g. Standard 1 tuition" /></label>
            <label>Amount (school currency)<input required type="number" min="0.01" step="0.01" value={structureAmount} onChange={event => setStructureAmount(event.target.value)} /></label>
            <label>Due date (optional)<input type="date" value={structureDueDate} onChange={event => setStructureDueDate(event.target.value)} /></label>
            <label className="finance-checkbox-label"><input type="checkbox" checked={structureMandatory} onChange={event => setStructureMandatory(event.target.checked)} /> Mandatory fee</label>
            <div className="finance-form-actions"><button className="workspace-primary" type="submit" disabled={busy || !categories.some(category => category.is_active)}>{busy ? "Saving…" : "Create structure"}</button></div>
          </form>}
          {canWrite && <div className="finance-package-builder">
            <h3>Class fee package</h3>
            <p>Create a complete fee schedule once. EduManager will generate an issued invoice for every active student currently enrolled in the selected class (or all classes).</p>
            <form className="finance-form finance-single-column" onSubmit={createFeePackage}>
              <label>Academic year<Select required value={packageYear} onChange={event => setPackageYear(event.target.value)}><option value="">Select year</option>{years.filter(year => ["active", "planned"].includes(year.status)).map(year => <option key={year.id} value={year.id}>{year.name}</option>)}</Select></label>
              <label>Class<Select value={packageClass} onChange={event => setPackageClass(event.target.value)}><option value="">All classes</option>{classes.filter(item => !item.academic_year_id || item.academic_year_id === packageYear).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></label>
              <label>Package name<input required minLength={2} maxLength={120} value={packageName} onChange={event => setPackageName(event.target.value)} placeholder="e.g. Form 2 Term 1 Fees" /></label>
              <label>Payment due date (optional)<input type="date" value={packageDueDate} onChange={event => setPackageDueDate(event.target.value)} /></label>
              <div className="finance-package-items">
                <strong>Fee items</strong>
                {packageItems.map((item, index) => <div className="finance-package-item" key={index}>
                  <label>Category<Select required value={item.categoryId} onChange={event => setPackageItems(current => current.map((row, i) => i === index ? { ...row, categoryId: event.target.value } : row))}><option value="">Select category</option>{categories.filter(category => category.is_active).map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</Select></label>
                  <label>Fee name<input required minLength={2} maxLength={120} value={item.name} onChange={event => setPackageItems(current => current.map((row, i) => i === index ? { ...row, name: event.target.value } : row))} placeholder="e.g. Tuition" /></label>
                  <label>Amount<input required type="number" min="0.01" step="0.01" value={item.amount} onChange={event => setPackageItems(current => current.map((row, i) => i === index ? { ...row, amount: event.target.value } : row))} /></label>
                  <label className="finance-checkbox-label"><input type="checkbox" checked={item.isMandatory} onChange={event => setPackageItems(current => current.map((row, i) => i === index ? { ...row, isMandatory: event.target.checked } : row))} /> Mandatory — include on student invoices</label>
                  {packageItems.length > 1 && <button type="button" className="workspace-secondary" onClick={() => setPackageItems(current => current.filter((_, i) => i !== index))}>Remove item</button>}
                </div>)}
                <button type="button" className="workspace-secondary" onClick={() => setPackageItems(current => [...current, { categoryId: "", name: "", amount: "", isMandatory: true }])}>Add fee item</button>
              </div>
              <p className="finance-empty-note">Only mandatory items are added to the automatically generated invoices. Optional items stay in the package and are not charged automatically.</p>
              <div className="finance-form-actions"><button className="workspace-primary" type="submit" disabled={busy || !categories.some(category => category.is_active)}>{busy ? "Creating package…" : "Create package & generate invoices"}</button></div>
            </form>
          </div>}
        </div>
      </div>}
    </section>}

    <section className="workspace-card finance-invoice-card">
      <div className="workspace-card-heading"><div><h2>Student invoices</h2><p>Issued invoices and their live outstanding balances</p></div><div className="finance-heading-actions"><button className="workspace-secondary" onClick={exportInvoicesExcel} disabled={filteredInvoices.length===0}><Download size={14}/> Export Excel</button>{!studentScopeId && <button className="workspace-secondary" onClick={() => setShowFeeSetup(value => !value)}>Fee setup</button>}<button className="workspace-secondary" onClick={() => void loadInvoices()} disabled={loading}><RefreshCw size={14} /> Refresh</button>{canWrite && <button className="workspace-primary compact" onClick={() => { setActionError(""); setShowCreate(value => !value); setSelectedYear(activeYear?.id ?? ""); }}><FilePlus2 size={15} /> Create invoice</button>}</div></div>
      {!canWrite && <p className="finance-read-only-note">You have read-only finance access.</p>}
      {loading ? <WorkspaceContentSkeleton />
        : loadError ? <div className="workspace-error"><strong>Finance records unavailable</strong><p>{loadError}</p><button onClick={() => void loadInvoices()}>Try again</button></div>
        : scopedInvoices.length ? <><div className="finance-invoice-filters">
        <label className="finance-search-field"><span>Search invoices</span><input type="search" value={invoiceSearch} onChange={event => setInvoiceSearch(event.target.value)} placeholder="Invoice number, student name or ID" /></label>
        <label><span>Show</span><Select value={invoiceFilter} onChange={event => setInvoiceFilter(event.target.value as typeof invoiceFilter)}><option value="all">All invoices</option><option value="outstanding">Outstanding</option><option value="paid">Fully paid</option><option value="overdue">Overdue</option></Select></label>
        <small>{filteredInvoices.length} of {scopedInvoices.length} invoices</small>
      </div><div className="workspace-table-wrap"><table className="table-stack"><thead><tr><th>INVOICE</th><th>STUDENT</th><th>ISSUED</th><th>TOTAL</th><th>PAID</th><th>OUTSTANDING</th><th>ACTION</th></tr></thead><tbody>{filteredInvoices.map(invoice => {
          const student = students.find(item => item.id === invoice.student_id);
          return <tr key={invoice.invoice_id}><td data-primary="true"><strong>{invoice.invoice_number}</strong></td><td data-label="Student">{studentName(student)}<small className="finance-student-id">{student?.student_id_number ?? invoice.student_id}</small></td><td data-label="Issued">{invoice.issue_date}</td><td data-label="Total">{formatMoney(invoice.invoice_total, invoice.currency_code)}</td><td data-label="Paid">{formatMoney(invoice.paid_total, invoice.currency_code)}</td><td data-label="Outstanding"><strong>{formatMoney(invoice.outstanding_balance, invoice.currency_code)}</strong></td><td>{canWrite && invoice.outstanding_balance > 0 && <button className="finance-table-action" onClick={() => { setPaymentInvoice(invoice); setPaymentAmount(String(invoice.outstanding_balance)); setActionError(""); }}>Record payment</button>}</td></tr>;
        })}{filteredInvoices.length === 0 && <tr><td colSpan={7} className="finance-no-results">No invoices match your search or selected filter.</td></tr>}</tbody></table></div></>
        : <div className="workspace-empty"><span><ReceiptText size={21} /></span><strong>No issued invoices yet</strong><p>Once your school creates and issues fee invoices, balances and payments will appear here. EduManager does not display sample finance figures.</p>{canWrite && <button onClick={() => { setShowCreate(true); setSelectedYear(activeYear?.id ?? ""); }}><FilePlus2 size={15} /> Create first invoice</button>}</div>}
    </section>

    {<section className="workspace-card finance-invoice-card">
      <div className="workspace-card-heading"><div><h2>{studentScopeId ? "Student receipt history" : "Payment register"}</h2><p>Recorded school-fee receipts, including reversed entries. Original records remain visible for audit purposes.</p></div><button className="workspace-secondary" onClick={() => void loadPayments()} disabled={paymentsLoading}><RefreshCw size={14}/> Refresh</button></div>
      {paymentsError && <div className="finance-message finance-error"><AlertCircle size={16}/>{paymentsError}</div>}
      {paymentsLoading ? <WorkspaceContentSkeleton />
        : payments.length ? <div className="workspace-table-wrap"><table className="table-stack"><thead><tr><th>RECEIPT</th><th>DATE</th><th>PAYER</th><th>METHOD</th><th>REFERENCE</th><th>AMOUNT</th><th>STATUS</th><th>ACTIONS</th></tr></thead><tbody>{payments.map(payment => <tr key={payment.id}><td data-primary="true"><strong>{payment.receipt_number}</strong>{payment.notes && <small className="finance-student-id">{payment.notes}</small>}</td><td data-label="Date">{new Date(payment.paid_at).toLocaleDateString("en-MW",{timeZone:"Africa/Blantyre"})}</td><td data-label="Payer">{payment.payer_name || "—"}</td><td data-label="Method">{payment.payment_method.replaceAll("_"," ")}</td><td data-label="Reference">{payment.reference || "—"}</td><td data-label="Amount">{formatMoney(payment.amount,payment.currency_code)}</td><td data-label="Status"><strong>{payment.status}</strong>{payment.reversal_reason && <small className="finance-student-id">{payment.reversal_reason}</small>}</td><td><div className="finance-payment-actions"><button className="finance-table-action" onClick={() => void viewPaymentReceipt(payment)} disabled={receiptLoading}>View receipt</button>{!manualOnly && canWrite && payment.status === "confirmed" && <button className="finance-table-action finance-reverse-action" onClick={() => { setReversalPayment(payment); setReversalReason(""); setActionError(""); }}>Reverse</button>}</div></td></tr>)}</tbody></table></div>
        : <div className="finance-empty-note">No fee payments have been recorded yet.</div>}
    </section>}

    {receiptError && <div className="finance-message finance-error"><AlertCircle size={16}/>{receiptError}<button className="workspace-secondary" onClick={() => setReceiptError("")}>Dismiss</button></div>}
    {receiptLoading && <section className="workspace-card finance-form-card"><WorkspaceContentSkeleton /></section>}
    {selectedReceipt && <section className="workspace-card finance-form-card finance-receipt-print">
      <div className="workspace-card-heading finance-receipt-actions"><div><h2>Payment receipt</h2><p>Original receipt record and invoice allocation details.</p></div><div className="finance-form-actions"><button className="workspace-secondary" onClick={() => window.print()}><ReceiptText size={14}/> Print receipt</button><button className="workspace-secondary" onClick={() => setSelectedReceipt(null)}>Close</button></div></div>
      {selectedReceipt.status === "reversed" && <div className="finance-message finance-error"><AlertCircle size={16}/>This receipt has been reversed. It is retained for audit and is not a refund confirmation.</div>}
      <div className="finance-receipt-heading"><div><span>EDUMANAGER</span><h2>OFFICIAL PAYMENT RECEIPT</h2><small>{selectedReceipt.receiptNumber}</small></div><strong className={selectedReceipt.status === "reversed" ? "finance-receipt-reversed" : "finance-receipt-confirmed"}>{selectedReceipt.status.toUpperCase()}</strong></div>
      <div className="finance-receipt-facts">
        <div><small>Amount received</small><strong>{formatMoney(selectedReceipt.amount, selectedReceipt.currencyCode)}</strong></div>
        <div><small>Payment date</small><strong>{new Date(selectedReceipt.paidAt).toLocaleString("en-MW",{timeZone:"Africa/Blantyre"})}</strong></div>
        <div><small>Payment method</small><strong>{selectedReceipt.paymentMethod.replaceAll("_"," ")}</strong></div>
        <div><small>Recorded by</small><strong>{selectedReceipt.recordedBy}</strong></div>
        <div><small>Recorded at</small><strong>{selectedReceipt.recordedAt ? new Date(selectedReceipt.recordedAt).toLocaleString("en-MW",{timeZone:"Africa/Blantyre"}) : "—"}</strong></div>
        <div><small>Payer</small><strong>{selectedReceipt.payerName || "—"}</strong></div>
        <div><small>Reference</small><strong>{selectedReceipt.reference || "—"}</strong></div>
      </div>
      <div className="finance-receipt-allocation"><h3>Invoice allocation</h3><div className="workspace-table-wrap"><table className="table-stack"><thead><tr><th>INVOICE</th><th>STUDENT</th><th>ALLOCATED</th></tr></thead><tbody>{selectedReceipt.allocations.map(item => <tr key={item.invoiceId}><td>{item.invoiceNumber}</td><td>{item.studentName || item.studentId}</td><td>{formatMoney(item.amount, selectedReceipt.currencyCode)}</td></tr>)}</tbody></table></div></div>
      {selectedReceipt.notes && <p className="finance-receipt-note"><strong>Notes:</strong> {selectedReceipt.notes}</p>}
      {selectedReceipt.status === "reversed" && <p className="finance-receipt-note"><strong>Reversal reason:</strong> {selectedReceipt.reversalReason}<br/><strong>Reversed at:</strong> {selectedReceipt.reversedAt ? new Date(selectedReceipt.reversedAt).toLocaleString("en-MW",{timeZone:"Africa/Blantyre"}) : "—"}</p>}
      <p className="finance-receipt-footer">This receipt records a payment entered by the school. It does not independently confirm bank settlement or a mobile-money provider transaction.</p>
    </section>}
    {!manualOnly && reversalPayment && <section className="workspace-card finance-form-card finance-reversal-form">
      <div className="workspace-card-heading"><div><h2>Reverse receipt</h2><p>{reversalPayment.receipt_number} · {formatMoney(reversalPayment.amount, reversalPayment.currency_code)}</p></div><button className="workspace-secondary" onClick={() => setReversalPayment(null)}>Close</button></div>
      <div className="finance-message finance-error"><AlertCircle size={16}/>This is an accounting correction only. It will remove the payment from the invoice's paid balance while preserving the original receipt and audit history. It does not refund money to the payer.</div>
      <form className="finance-form" onSubmit={submitPaymentReversal}>
        <label>Reason for reversal<textarea required minLength={3} maxLength={500} rows={3} value={reversalReason} onChange={event => setReversalReason(event.target.value)} placeholder="Explain why this receipt must be reversed."/></label>
        <div className="finance-form-actions"><button className="workspace-primary" type="submit" disabled={busy || reversalReason.trim().length < 3}>{busy ? "Reversing…" : "Confirm receipt reversal"}</button></div>
      </form>
    </section>}
    {showCreate && <section ref={createFormRef} className="workspace-card finance-form-card"><div className="workspace-card-heading"><div><h2>Create a fee invoice</h2><p>Start with a draft. Review it before issuing it to the student account.</p></div><button className="workspace-secondary" onClick={() => setShowCreate(false)}>Close</button></div>
      {(!students.length || !years.length) ? <p className="finance-read-only-note">An active student and academic year are required. Make sure your account has student-record access and the school has completed its academic setup.</p>
        : <form className="finance-form" onSubmit={createDraft}>
          <label>Student<Select required disabled={Boolean(studentScopeId)} value={selectedStudent} onChange={event => { setSelectedStudent(event.target.value); setSelectedStructureId(""); }}><option value="">Select student</option>{students.filter(student => !studentScopeId || student.id === studentScopeId).map(student => <option key={student.id} value={student.id}>{studentName(student)} · {student.student_id_number}</option>)}</Select></label>
          <label>Academic year<Select required value={selectedYear} onChange={event => { setSelectedYear(event.target.value); setSelectedStructureId(""); }}><option value="">Select year</option>{years.filter(year => ["active", "planned"].includes(year.status)).map(year => <option key={year.id} value={year.id}>{year.name}</option>)}</Select></label>
          <label>Fee structure (optional)<Select value={selectedStructureId} onChange={event => { const id = event.target.value; setSelectedStructureId(id); const selected = structures.find(item => item.id === id); if (selected) { setDescription(selected.name); setAmount(String(selected.amount)); } }}><option value="">Manual fee line</option>{applicableStructures.map(item => <option key={item.id} value={item.id}>{item.name} · {(item.class_id ? classes.find(entry => entry.id === item.class_id)?.name ?? "Class-specific" : "All classes")} · {formatMoney(item.amount, item.currency_code)}</option>)}</Select></label>
          <small className="finance-read-only-note">Class-specific fee structures are shown only when the selected student has an active class placement in this academic year.</small>
          <label>Fee description<input required maxLength={200} value={description} onChange={event => { setDescription(event.target.value); setSelectedStructureId(""); }} /></label>
          <label>Amount ({currency})<input required type="number" min="0.01" step="0.01" value={amount} onChange={event => { setAmount(event.target.value); setSelectedStructureId(""); }} placeholder="e.g. 125000" /></label>
          <label>Due date (optional)<input type="date" value={dueDate} onChange={event => setDueDate(event.target.value)} /></label>
          <label>Notes (optional)<input maxLength={1000} value={notes} onChange={event => setNotes(event.target.value)} /></label>
          <div className="finance-form-actions"><button className="workspace-primary" type="submit" disabled={busy}>{busy ? "Creating draft…" : "Create draft invoice"}</button></div>
        </form>}
    </section>}

    {paymentInvoice && <section className="workspace-card finance-form-card"><div className="workspace-card-heading"><div><h2>Record a payment</h2><p>{paymentInvoice.invoice_number} · Outstanding {formatMoney(paymentInvoice.outstanding_balance, paymentInvoice.currency_code)}</p></div><button className="workspace-secondary" onClick={() => setPaymentInvoice(null)}>Close</button></div>
      <form className="finance-form" onSubmit={recordPayment}>
        <label>Amount received<input required type="number" min="0.01" max={paymentInvoice.outstanding_balance} step="0.01" value={paymentAmount} onChange={event => setPaymentAmount(event.target.value)} /></label>
        <label>Payment method<Select value={paymentMethod} onChange={event => setPaymentMethod(event.target.value)}><option value="cash">Cash</option><option value="bank_transfer">Bank transfer</option><option value="airtel_money">Airtel Money</option><option value="mpamba">Mpamba</option><option value="mobile_money">Other mobile money</option><option value="cheque">Cheque</option><option value="other">Other</option></Select></label>
        <label>Payer name (optional)<input maxLength={160} value={payerName} onChange={event => setPayerName(event.target.value)} /></label>
        <label>Reference (optional)<input maxLength={160} value={reference} onChange={event => setReference(event.target.value)} /></label>
        <label>Payment date<input required type="date" value={paymentDate} max={schoolToday()} onChange={event => setPaymentDate(event.target.value)} /></label>
        <label>Notes (optional)<textarea maxLength={1000} value={paymentNotes} onChange={event => setPaymentNotes(event.target.value)} rows={3} /></label>
        <div className="finance-form-actions"><button className="workspace-primary" type="submit" disabled={busy}>{busy ? "Recording…" : "Record payment"}</button></div>
      </form>
    </section>}
  </div>;
}
