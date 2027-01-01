import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import {
  BookOpen, ClipboardCheck, GraduationCap, LayoutDashboard, Wallet,
  LogOut, Plus, School, Search, ShieldCheck, Users, X, Layers3, CalendarRange, ArrowLeftRight, Mail, Megaphone, Settings, BriefcaseBusiness, ClipboardList, Download,
} from "lucide-react";
import { supabase } from "./supabase";
import "./workspace.css";
import "./atlas.css";
import "./atlas-shared.css";
import StudentProfile from "./StudentProfile";
import StudentTransfers from "./StudentTransfers";
import StudentBulkImport from "./StudentBulkImport";
import SchoolSchedules from "./SchoolSchedules";
import SchoolInvitations from "./SchoolInvitations";
import Attendance from "./Attendance";
import Finance from "./FinanceAccounts";
import Notices from "./Notices";
import SchoolSettings from "./SchoolSettings";
import AcademicSubjects from "./AcademicSubjects";
import StaffManagement from "./StaffManagement";
import PayrollManagement from "./PayrollManagement";
import Assessments from "./Assessments";
import AcademicReports from "./AcademicReports";
import SchoolReports from "./SchoolReports";
import OverviewDashboard from "./OverviewDashboard";
import PlatformBilling from "./PlatformBilling";
import { getOverviewPlan, scopedValue, sectionScope, type Scoped } from "./overviewModel";
import { WorkspaceContentSkeleton } from "./Skeleton";
import { localDate } from "./attendance-date";
import { Select } from "./SearchableSelect";

export type SchoolMembership = {
  id: string; name: string; slug: string; schoolIdNumber: string; role: string;
  countryCode: string; timezone: string; status: string;
};

type AcademicYear = { id: string; name: string; starts_on: string | null; ends_on: string | null; status: string };
type AcademicTerm = { id: string; name: string; academic_year_id: string; starts_on: string | null; ends_on: string | null; status: string };
type SchoolClass = { id: string; name: string; level_code: string | null; stream: string | null; capacity: number | null; status: string; academic_year_id?: string };
type Student = { id: string; student_id_number: string; admission_number: string; first_name: string; last_name: string; other_names: string | null; date_of_birth: string | null; admission_date: string; status: string };
type ClassEnrolment = { id: string; student_id: string; class_id: string; academic_year_id: string; status: string };
type WorkspaceData = { years: AcademicYear[]; terms: AcademicTerm[]; classes: SchoolClass[]; students: Student[]; enrolments: ClassEnrolment[] };
type Page = "Overview" | "Students" | "Attendance" | "Academics" | "Classes" | "Transfers" | "Schedules" | "Invitations" | "People & access" | "Finance" | "Notices" | "Settings" | "Subjects" | "Staff" | "Payroll" | "Assessments" | "Academic reports" | "Reports" | "Subscription" | "Platform billing";
type LoadState = { status: "loading" } | { status: "ready"; data: WorkspaceData } | { status: "error"; message: string };
type SubscriptionAccess = {
  allowed: boolean;
  accessMode?: "full" | "grace" | "read_only";
  reason?: string;
  graceUntil?: string | null;
  periodEndsAt?: string | null;
  studentCount?: number;
  studentLimit?: number | null;
  planName?: string | null;
};

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");
const PAGE_SIZE = 100;
const nav = [
  { label: "Overview" as Page, icon: LayoutDashboard, group: "WORKSPACE" },
  { label: "Finance" as Page, icon: Wallet, group: "FINANCE" },
  { label: "Notices" as Page, icon: Megaphone, group: "COMMUNICATION" },
  { label: "Settings" as Page, icon: Settings, group: "ADMINISTRATION" },
  { label: "Staff" as Page, icon: BriefcaseBusiness, group: "STAFF" },
  { label: "Payroll" as Page, icon: Wallet, group: "STAFF" },
  { label: "Students" as Page, icon: Users, group: "WORKSPACE" },
  { label: "Attendance" as Page, icon: ClipboardCheck, group: "WORKSPACE" },
  { label: "Transfers" as Page, icon: ArrowLeftRight, group: "WORKSPACE" },
  { label: "Schedules" as Page, icon: CalendarRange, group: "ACADEMICS" },
  { label: "Academics" as Page, icon: BookOpen, group: "ACADEMICS" },
  { label: "Subjects" as Page, icon: BookOpen, group: "ACADEMICS" },
  { label: "Assessments" as Page, icon: ClipboardList, group: "ACADEMICS" },
  { label: "Academic reports" as Page, icon: ClipboardList, group: "ACADEMICS" },
  { label: "Reports" as Page, icon: ClipboardList, group: "REPORTS" },
  { label: "Classes" as Page, icon: Layers3, group: "ACADEMICS" },
  { label: "Invitations" as Page, icon: Mail, group: "ACCOUNT" },
  { label: "Subscription" as Page, icon: ShieldCheck, group: "ACCOUNT" },
  { label: "Platform billing" as Page, icon: Wallet, group: "PLATFORM" },
  { label: "People & access" as Page, icon: Users, group: "ADMINISTRATION" },
];

const groupOrder = ["WORKSPACE", "ACADEMICS", "REPORTS", "FINANCE", "STAFF", "COMMUNICATION", "ADMINISTRATION", "ACCOUNT", "PLATFORM"] as const;
const groupLabels: Record<string, string> = { WORKSPACE: "Workspace", ACADEMICS: "Academics", REPORTS: "Reports", FINANCE: "Finance", STAFF: "Staff", COMMUNICATION: "Notices", ADMINISTRATION: "Admin", ACCOUNT: "Account", PLATFORM: "Platform administration" };
const railLabels: Record<string, string> = { WORKSPACE: "Home", ACADEMICS: "Learning", REPORTS: "Reports", FINANCE: "Finance", STAFF: "Staff", COMMUNICATION: "Notices", ADMINISTRATION: "Admin", ACCOUNT: "Account", PLATFORM: "Platform" };
const groupIcons = { WORKSPACE: LayoutDashboard, ACADEMICS: BookOpen, REPORTS: ClipboardList, FINANCE: Wallet, STAFF: BriefcaseBusiness, COMMUNICATION: Megaphone, ADMINISTRATION: Settings, ACCOUNT: Mail, PLATFORM: ShieldCheck } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function stringOrNull(value: unknown): string | null { return typeof value === "string" ? value : null; }
function parseYear(value: unknown): AcademicYear | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string" || typeof value.status !== "string") return null;
  return { id: value.id, name: value.name, starts_on: stringOrNull(value.starts_on), ends_on: stringOrNull(value.ends_on), status: value.status };
}
function parseTerm(value: unknown): AcademicTerm | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string" || typeof value.academic_year_id !== "string" || typeof value.status !== "string") return null;
  return { id: value.id, name: value.name, academic_year_id: value.academic_year_id, starts_on: stringOrNull(value.starts_on), ends_on: stringOrNull(value.ends_on), status: value.status };
}
function parseClass(value: unknown): SchoolClass | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string" || typeof value.status !== "string") return null;
  return { id: value.id, name: value.name, level_code: stringOrNull(value.level_code), stream: stringOrNull(value.stream), capacity: typeof value.capacity === "number" ? value.capacity : null, status: value.status, academic_year_id: stringOrNull(value.academic_year_id) ?? undefined };
}
function parseStudent(value: unknown): Student | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.student_id_number !== "string" || typeof value.admission_number !== "string" || typeof value.first_name !== "string" || typeof value.last_name !== "string" || typeof value.status !== "string" || typeof value.admission_date !== "string") return null;
  return { id: value.id, student_id_number: value.student_id_number, admission_number: value.admission_number, first_name: value.first_name, last_name: value.last_name, other_names: stringOrNull(value.other_names), date_of_birth: stringOrNull(value.date_of_birth), admission_date: value.admission_date, status: value.status };
}
async function loadResource<T>(schoolId: string, resource: string, token: string, parse: (row: unknown) => T | null): Promise<T[]> {
  const result: T[] = [];
  for (let offset = 0; offset < 10000; offset += PAGE_SIZE) {
    const response = await fetch(`${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/records/${resource}?limit=${PAGE_SIZE}&offset=${offset}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, cache: "no-store" });
    if (response.status === 401) throw new Error("Your session has expired. Please sign in again.");
    if (response.status === 403) throw new Error("Your membership does not have permission to view these records.");
    if (!response.ok) throw new Error("EduManager could not load school records. Please try again.");
    const body: unknown = await response.json();
    if (!isRecord(body) || !Array.isArray(body.data)) throw new Error("The school records response was incomplete.");
    const rows = body.data.map(parse);
    if (rows.some((row) => row === null)) throw new Error("EduManager received an invalid school record.");
    result.push(...rows as T[]);
    if (body.data.length < PAGE_SIZE) return result;
  }
  throw new Error("This section contains more than 10,000 records. Narrow the view before loading more.");
}
function parseEnrolment(value: unknown): ClassEnrolment | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.student_id !== "string"
    || typeof value.class_id !== "string" || typeof value.academic_year_id !== "string" || typeof value.status !== "string") return null;
  return { id: value.id, student_id: value.student_id, class_id: value.class_id, academic_year_id: value.academic_year_id, status: value.status };
}
function formatDate(value: string | null): string {
  if (!value) return "Not set";
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("en-MW", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Blantyre" }).format(date);
}
function displayName(student: Student): string {
  return [student.first_name, student.other_names, student.last_name].filter(Boolean).join(" ");
}

export default function SchoolWorkspace({ session, schools, onSignOut, signingOut }: {
  session: Session; schools: SchoolMembership[]; onSignOut: () => void; signingOut: boolean;
}) {
  const requestedPage = new URLSearchParams(window.location.search).get("page");
  const [page, setPage] = useState<Page>(requestedPage === "Subscription" ? "Subscription" : "Overview");
  const [staffEntryTab, setStaffEntryTab] = useState<"directory" | "leave">("directory");
  useEffect(() => { if (page !== "Staff") setStaffEntryTab("directory"); }, [page]);
  const requestedSchoolId = new URLSearchParams(window.location.search).get("schoolId");
  const [selectedSchoolId, setSelectedSchoolId] = useState(
    schools.find(school => school.id === requestedSchoolId)?.id ?? schools[0]?.id ?? ""
  );
  // Everything loaded for a school is stored with the (user, school) scope it belongs to and is only
  // returned for that same scope, so switching school or user can never render the previous one's records.
  const workspaceScope = sectionScope(session.user.id, selectedSchoolId);
  const [rawState, setRawState] = useState<Scoped<LoadState>>({ scope: workspaceScope, value: { status: "loading" } });
  const [rawPermissions, setRawPermissions] = useState<Scoped<{ items: string[]; loaded: boolean }>>({ scope: workspaceScope, value: { items: [], loaded: false } });
  const state = scopedValue<LoadState>(rawState, workspaceScope, { status: "loading" });
  const permissionsEntry = scopedValue(rawPermissions, workspaceScope, { items: [] as string[], loaded: false });
  const permissions = permissionsEntry.items;
  const permissionsLoaded = permissionsEntry.loaded;
  const setState = useCallback((value: LoadState) => setRawState({ scope: workspaceScope, value }), [workspaceScope]);
  const setPermissions = useCallback((items: string[]) => setRawPermissions((current) => ({ scope: workspaceScope, value: { items, loaded: current.scope === workspaceScope ? current.value.loaded : false } })), [workspaceScope]);
  const setPermissionsLoaded = useCallback((loaded: boolean) => setRawPermissions((current) => ({ scope: workspaceScope, value: { items: current.scope === workspaceScope ? current.value.items : [], loaded } })), [workspaceScope]);
  const [refresh, setRefresh] = useState(0);
  const [query, setQuery] = useState("");
  const [navQuery, setNavQuery] = useState("");
  const [studentStatusFilter, setStudentStatusFilter] = useState("all");
  const [studentYearFilter, setStudentYearFilter] = useState("all");
  const [studentClassFilter, setStudentClassFilter] = useState("all");
  const [studentAcademicYearId, setStudentAcademicYearId] = useState("");
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [modal, setModal] = useState<"student" | "year" | "term" | "class" | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [rawSubscriptionAccess, setRawSubscriptionAccess] = useState<Scoped<SubscriptionAccess | null>>({ scope: workspaceScope, value: null });
  const subscriptionAccess = scopedValue<SubscriptionAccess | null>(rawSubscriptionAccess, workspaceScope, null);
  const setSubscriptionAccess = useCallback((value: SubscriptionAccess | null) => setRawSubscriptionAccess({ scope: workspaceScope, value }), [workspaceScope]);
  const [newSchoolName, setNewSchoolName] = useState("");
  const [newSchoolType, setNewSchoolType] = useState("private");
  const [creatingSchool, setCreatingSchool] = useState(false);
  const [createSchoolError, setCreateSchoolError] = useState("");
  const [createSchoolMessage, setCreateSchoolMessage] = useState("");
  const [showFounderSchoolForm, setShowFounderSchoolForm] = useState(false);
  const isPlatformFounder = session.user.id === "0f010e28-cfeb-4bef-845c-fc548dc07167";
  const selectedSchool = useMemo(() => schools.find((school) => school.id === selectedSchoolId) ?? null, [schools, selectedSchoolId]);
  useEffect(() => { setQuery(""); setStudentStatusFilter("all"); setStudentYearFilter("all"); setStudentClassFilter("all"); setSelectedStudentId(null); }, [selectedSchoolId]);
  const canManage = selectedSchool?.role === "school_owner" || selectedSchool?.role === "school_admin";
  useEffect(() => {
    if (!selectedSchoolId || !session.access_token || !supabase) {
      setSubscriptionAccess(null);
      return;
    }
    let active = true;
    void supabase.rpc("platform_check_my_school_entitlement", {
      p_school_id: selectedSchoolId,
      p_entitlement_key: "school_access",
    }).then(({ data, error: accessError }) => {
      if (!active) return;
      if (accessError || !isRecord(data)) {
        setSubscriptionAccess(null);
        return;
      }
      const accessMode = data.accessMode;
      setSubscriptionAccess({
        allowed: data.allowed === true,
        ...(accessMode === "full" || accessMode === "grace" || accessMode === "read_only" ? { accessMode } : {}),
        reason: typeof data.reason === "string" ? data.reason : undefined,
        graceUntil: stringOrNull(data.graceUntil),
        periodEndsAt: stringOrNull(data.periodEndsAt),
        studentCount: typeof data.studentCount === "number" ? data.studentCount : undefined,
        studentLimit: typeof data.studentLimit === "number" ? data.studentLimit : null,
        planName: stringOrNull(data.planName),
      });
    }, () => {
      if (active) setSubscriptionAccess(null);
    });
    return () => { active = false; };
  }, [selectedSchoolId, session.user.id, session.access_token, refresh]);
  const canManageMembers = permissions.includes("users:manage");
  const canReadStudents = permissions.includes("students:read");
  const canReadFinance = permissions.includes("finance:read");
  const canReadPayroll = permissions.includes("staff:payroll:read");
  const canWriteStudents = permissions.includes("students:write");
  const canReadAcademics = permissions.includes("academics:read");
  const canRegisterStudents = canWriteStudents && canReadAcademics
    && (selectedSchool?.role === "school_owner" || selectedSchool?.role === "school_admin");
  const canReadAttendance = permissions.includes("attendance:read") && canReadAcademics;
  const canWriteAcademics = permissions.includes("academics:write");
  const canReadNotices = permissions.includes("notices:read");
  const canWriteNotices = permissions.includes("notices:write");
  const canManageSettings = permissions.includes("school:manage");
  const canReadStaff = permissions.includes("staff:read");
  const canRequestStaffLeave = permissions.includes("staff:leave:request");
  const canManagePayroll = permissions.includes("staff:payroll:manage");
  const canApprovePayroll = permissions.includes("staff:payroll:approve");
  const canReadWorkspaceData = canReadStudents || canReadAcademics || canReadFinance || canReadPayroll;
  const overviewPlan = useMemo(() => getOverviewPlan(permissions), [permissions]);
  const visibleNav = nav.filter(({ label }) => label === "Overview" || label === "Invitations"
    || (label === "People & access" && canManageMembers)
    || (label === "Subscription" && canManage)
    || (label === "Platform billing" && isPlatformFounder)
    || (label === "Finance" && (permissions.includes("finance:read") || permissions.includes("finance:write")) )
    || (label === "Notices" && canReadNotices)
    || (label === "Settings" && canManageSettings)
    || (label === "Staff" && canReadStaff)
    || (label === "Payroll" && canReadPayroll)
    || (label === "Transfers" && canManage && canReadStudents && canWriteStudents)
    || (label === "Students" && canReadStudents)
    || (label === "Attendance" && canReadAttendance)
    || (label === "Reports" && (canReadStudents || canReadAttendance || canReadFinance || canReadPayroll))
    || (["Schedules", "Academics", "Classes", "Subjects", "Assessments", "Academic reports"].includes(label) && canReadAcademics));
  const activeYear = state.status === "ready" ? state.data.years.find((year) => year.status === "active") : undefined;
  const setupComplete = !canReadAcademics || Boolean(state.status === "ready" && activeYear && state.data.classes.some((item) => item.status === "active" && item.academic_year_id === activeYear.id));

  const reload = useCallback(() => setRefresh((value) => value + 1), []);

  useEffect(() => {
    if (!selectedSchoolId || !session.access_token || !supabase) {
      setPermissions([]); setPermissionsLoaded(true); return;
    }
    let active = true;
    setPermissionsLoaded(false);
    void supabase.rpc("get_my_school_permissions", { p_school_id: selectedSchoolId }).then(({ data, error: permissionError }) => {
      if (!active) return;
      setPermissions(!permissionError && Array.isArray(data) ? data.filter((item): item is string => typeof item === "string") : []);
      setPermissionsLoaded(true);
    });
    return () => { active = false; };
  }, [selectedSchoolId, session.user.id, session.access_token, refresh]);

  useEffect(() => {
    if (!selectedSchoolId || !session.access_token) return;
    let active = true;
    if (!permissionsLoaded) {
      setState({ status: "loading" });
      return () => { active = false; };
    }
    if (!canReadWorkspaceData) {
      setState({ status: "ready", data: { years: [], terms: [], classes: [], students: [], enrolments: [] } });
      return () => { active = false; };
    }
    setState({ status: "loading" });
    Promise.all([
      canReadAcademics ? loadResource(selectedSchoolId, "academic-years", session.access_token, parseYear) : Promise.resolve([]),
      canReadAcademics ? loadResource(selectedSchoolId, "academic-terms", session.access_token, parseTerm) : Promise.resolve([]),
      canReadAcademics ? loadResource(selectedSchoolId, "classes", session.access_token, parseClass) : Promise.resolve([]),
      canReadStudents ? loadResource(selectedSchoolId, "students", session.access_token, parseStudent) : Promise.resolve([]),
      canReadStudents ? loadResource(selectedSchoolId, "enrolments", session.access_token, parseEnrolment) : Promise.resolve([]),
    ]).then(([years, terms, classes, students, enrolments]) => {
      if (active) setState({ status: "ready", data: { years, terms, classes, students, enrolments } });
    }).catch((reason: unknown) => {
      if (active) setState({ status: "error", message: reason instanceof Error ? reason.message : "Unable to load your school workspace." });
    });
    return () => { active = false; };
  }, [selectedSchoolId, session.user.id, permissionsLoaded, canReadWorkspaceData, canReadAcademics, canReadStudents, session.access_token, refresh]);

  useEffect(() => {
    if (!visibleNav.some(item => item.label === page)) setPage("Overview");
  }, [visibleNav, page]);

  const data = state.status === "ready" ? state.data : null;
  const studentYearClasses = useMemo(() => data?.classes.filter(item =>
    item.status === "active" && (studentYearFilter === "all" || item.academic_year_id === studentYearFilter)
  ) ?? [], [data?.classes, studentYearFilter]);
  const enrolledStudentIds = useMemo(() => new Set((data?.enrolments ?? []).filter(item =>
    item.status === "active"
    && (studentYearFilter === "all" || item.academic_year_id === studentYearFilter)
    && (studentClassFilter === "all" || item.class_id === studentClassFilter)
  ).map(item => item.student_id)), [data?.enrolments, studentYearFilter, studentClassFilter]);
  const filteredStudents = useMemo(() => (data?.students ?? []).filter(student =>
    [displayName(student), student.student_id_number, student.admission_number, student.status].join(" ").toLowerCase().includes(query.toLowerCase())
    && (studentStatusFilter === "all" || student.status === studentStatusFilter)
    && (studentYearFilter === "all" || enrolledStudentIds.has(student.id))
    && (studentClassFilter === "all" || enrolledStudentIds.has(student.id))
  ), [data?.students, query, studentStatusFilter, studentYearFilter, studentClassFilter, enrolledStudentIds]);

  async function saveRecord(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !selectedSchool || (modal === "student" ? !canRegisterStudents : !canWriteAcademics)) {
      setError("Your current school permissions do not allow this action.");
      return;
    }
    setSaving(true); setError(""); setNotice("");
    const form = new FormData(event.currentTarget);
    let table = "";
    let values: Record<string, unknown> = { school_id: selectedSchool.id };
    if (modal === "student") {
      const textValue = (key: string) => String(form.get(key) ?? "").trim() || null;
      if (!textValue("class_id") || !textValue("academic_year_id")) {
        setSaving(false);
        setError("Select an academic year and a class before registering this student.");
        return;
      }
      const { data: createdStudent, error: studentError } = await supabase.rpc("register_student", {
        p_school_id: selectedSchool.id,
        p_first_name: String(form.get("first_name") ?? "").trim(),
        p_last_name: String(form.get("last_name") ?? "").trim(),
        p_other_names: textValue("other_names"),
        p_date_of_birth: textValue("date_of_birth"),
        p_admission_date: textValue("admission_date"),
        p_sex: textValue("sex"),
        p_nationality: textValue("nationality"),
        p_district: textValue("district"),
        p_traditional_authority: textValue("traditional_authority"),
        p_village: textValue("village"),
        p_residential_address: textValue("residential_address"),
        p_student_phone: textValue("student_phone"),
        p_student_email: textValue("student_email"),
        p_previous_school: textValue("previous_school"),
        p_guardian_1_name: textValue("guardian_1_name"),
        p_guardian_1_relationship: textValue("guardian_1_relationship"),
        p_guardian_1_phone: textValue("guardian_1_phone"),
        p_guardian_1_email: textValue("guardian_1_email"),
        p_guardian_2_name: textValue("guardian_2_name"),
        p_guardian_2_relationship: textValue("guardian_2_relationship"),
        p_guardian_2_phone: textValue("guardian_2_phone"),
        p_guardian_2_email: textValue("guardian_2_email"),
        p_class_id: textValue("class_id"),
        p_academic_year_id: textValue("academic_year_id"),
      });
      setSaving(false);
      if (studentError) {
        setError(studentError.message.includes("not authorized") ? "Only an active school owner or administrator can register students." : studentError.message.includes("class") ? studentError.message : "We couldn't register this student. Check the details and try again.");
        return;
      }
      const record = Array.isArray(createdStudent) ? createdStudent[0] : createdStudent;
      const identifiers = isRecord(record) ? `Student ID: ${String(record.student_id_number ?? "assigned")} · Admission No: ${String(record.admission_number ?? "assigned")}` : "Both student numbers have been assigned.";
      setModal(null); setNotice(`Student registered successfully. ${identifiers}`); reload();
      return;
    } else if (modal === "year") {
      table = "academic_years";
      const startsOn = String(form.get("starts_on") ?? "");
      const endsOn = String(form.get("ends_on") ?? "");
      if (!startsOn || !endsOn || endsOn < startsOn) {
        setSaving(false);
        setError("The academic year end date must be on or after its start date.");
        return;
      }
      values = { ...values, name: String(form.get("name") ?? "").trim(), starts_on: startsOn, ends_on: endsOn, status: "active" };
    } else if (modal === "term") {
      table = "academic_terms";
      const academicYearId = String(form.get("academic_year_id") ?? "");
      const startsOn = String(form.get("starts_on") ?? "");
      const endsOn = String(form.get("ends_on") ?? "");
      const academicYear = data?.years.find((year) => year.id === academicYearId);
      if (!academicYear || !startsOn || !endsOn || endsOn < startsOn
        || (academicYear.starts_on && startsOn < academicYear.starts_on)
        || (academicYear.ends_on && endsOn > academicYear.ends_on)) {
        setSaving(false);
        setError("The term dates must be valid and fall within the selected academic year.");
        return;
      }
      values = { ...values, academic_year_id: academicYearId, name: String(form.get("name") ?? "").trim(), starts_on: startsOn, ends_on: endsOn, status: "planned" };
    } else if (modal === "class") {
      table = "school_classes";
      values = { ...values, academic_year_id: String(form.get("academic_year_id") ?? ""), name: String(form.get("name") ?? "").trim(), level_code: String(form.get("level_code") ?? "").trim() || null, stream: String(form.get("stream") ?? "").trim() || null, capacity: form.get("capacity") ? Number(form.get("capacity")) : null, status: "active" };
    }
    const { error: saveError } = await supabase.from(table).insert(values);
    setSaving(false);
    if (saveError) {
      setError(saveError.code === "23505" ? "That record already exists. Check the name or admission number." : saveError.message === "new row violates row-level security policy for table" ? "Your account does not have permission to add this record." : "We couldn't save that record. Check the details and try again.");
      return;
    }
    setModal(null); setNotice("Record saved successfully."); reload();
  }

  async function createSchool(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isPlatformFounder || !session.access_token) return;
    setCreatingSchool(true);
    setCreateSchoolError("");
    setCreateSchoolMessage("");
    try {
      const response = await fetch(`${API_URL}/api/v1/platform/schools`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          schoolName: newSchoolName.trim(),
          schoolType: newSchoolType,
        }),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        const message = isRecord(result) && typeof result.message === "string"
          ? result.message : "The school could not be created. Please try again.";
        throw new Error(message);
      }
      if (!isRecord(result) || !isRecord(result.data) || typeof result.data.school_id !== "string") {
        throw new Error("The school was created, but its workspace identifier was not returned.");
      }
      setCreateSchoolMessage("School created. Opening its workspace…");
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.set("schoolId", result.data.school_id);
      window.location.assign(nextUrl.toString());
    } catch (cause) {
      setCreateSchoolError(cause instanceof Error ? cause.message : "The school could not be created. Please try again.");
      setCreatingSchool(false);
    }
  }

  if (!schools.length) return <main className="school-onboarding-page"><section className="school-onboarding-card">
    <div className="workspace-brand"><span className="brand-mark"><GraduationCap size={22} /></span><strong>edu<span>manager</span></strong></div>
    <span className="workspace-eyebrow">SCHOOL ACCESS</span>
    <h1>Your school workspace isn't connected yet.</h1>
    <p>{isPlatformFounder
      ? "Create the school's basic record here. The school's administrator will complete its education levels, academic year, classes and other settings after ownership is transferred."
      : "Your EduManager account is ready, but it does not currently belong to an active school. School registration is coordinated by the EduManager Founder."}</p>
    {isPlatformFounder && <section className="school-invitations-panel">
      <div className="school-invitations-heading"><span className="school-invitations-icon"><School size={18} /></span><div><strong>Create a school</strong><small>Only the school name and school type are required.</small></div></div>
      <form onSubmit={createSchool}>
        <label>School name<input required minLength={2} maxLength={160} value={newSchoolName} onChange={event => setNewSchoolName(event.target.value)} placeholder="Enter the official school name" /></label>
        <label>School type<Select value={newSchoolType} onChange={event => setNewSchoolType(event.target.value)}>
          <option value="government">Government</option>
          <option value="private">Private</option>
          <option value="faith_based">Faith-based</option>
          <option value="community">Community</option>
          <option value="international">International</option>
          <option value="other">Other</option>
        </Select></label>
        {createSchoolError && <div className="invitation-error" role="alert">{createSchoolError}</div>}
        {createSchoolMessage && <div className="invitation-message" role="status">{createSchoolMessage}</div>}
        <button className="workspace-primary onboarding-submit" type="submit" disabled={creatingSchool || newSchoolName.trim().length < 2}>
          {creatingSchool ? "Creating school…" : "Create school"} <Plus size={16} />
        </button>
      </form>
    </section>}
    <SchoolInvitations session={session} />
    {!isPlatformFounder && <div className="school-access-explainer">
      <strong>How to get access</strong>
      <p>Accept an invitation from an existing school administrator. If you are coordinating the pilot school, contact the EduManager Founder to arrange the approved setup.</p>
      <p>School registration remains restricted to the EduManager Founder.</p>
    </div>}
    <button className="workspace-secondary onboarding-signout" onClick={onSignOut} disabled={signingOut}>Sign out</button>
  </section></main>;

  const exportStudentsCsv=()=>{
    if(!data)return;
    const cell=(value:string)=>{const safe=["=","+","-","@"].includes(value.trimStart().charAt(0))?"\u0027"+value:value;return `"${safe.replaceAll('"','""')}"`;};
    const rows=[
      ["Student ID","Admission number","First name","Other names","Last name","Date of birth","Admission date","Current class","Academic year","Status"],
      ...filteredStudents.map(student=>{
        const placement=data.enrolments.find(item=>item.student_id===student.id&&item.status==="active");
        const schoolClass=placement?data.classes.find(item=>item.id===placement.class_id):undefined;
        const year=placement?data.years.find(item=>item.id===placement.academic_year_id):undefined;
        return [student.student_id_number,student.admission_number,student.first_name,student.other_names??"",
          student.last_name,student.date_of_birth??"",student.admission_date,
          schoolClass?[schoolClass.name,schoolClass.stream].filter(Boolean).join(" · "):"",
          year?.name??"",student.status];
      }),
    ];
    const csv="\uFEFF"+rows.map(row=>row.map(value=>cell(String(value))).join(",")).join("\r\n");
    const blob=new Blob([csv],{type:"text/csv;charset=utf-8;"});
    const url=URL.createObjectURL(blob);
    const link=document.createElement("a");
    link.href=url;
    link.download=`edumanager-students-${localDate()}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  };

  const pageTitle = page === "Overview" ? "School overview" : page;
  const navGroups = groupOrder.map((group) => ({ group, items: visibleNav.filter((item) => item.group === group && (group === "ACCOUNT" || group === "ADMINISTRATION" || group === "REPORTS" || setupComplete || item.label === "Overview" || item.label === "Finance")) })).filter((entry) => entry.items.length > 0);
  const activeGroup = navGroups.find((entry) => entry.items.some((item) => item.label === page))?.group ?? navGroups[0]?.group;
  const displayedNavGroups = navQuery.trim()
    ? navGroups.map((entry) => ({ ...entry, items: entry.items.filter((item) => item.label.toLowerCase().includes(navQuery.trim().toLowerCase()) || groupLabels[entry.group].toLowerCase().includes(navQuery.trim().toLowerCase())) })).filter((entry) => entry.items.length > 0)
    : navGroups.filter((entry) => entry.group === activeGroup);
  const studentUsagePercent = subscriptionAccess?.studentLimit && subscriptionAccess.studentLimit > 0
    ? Math.round(((subscriptionAccess.studentCount ?? 0) / subscriptionAccess.studentLimit) * 100) : 0;
  const graceEndDate = subscriptionAccess?.graceUntil ? formatDate(subscriptionAccess.graceUntil.slice(0, 10)) : "the end of your grace period";
  return (
    <div className="workspace-shell">
      <a className="atlas-skip" href="#workspace-main-content" onClick={(event) => { event.preventDefault(); document.getElementById("workspace-main-content")?.focus(); }}>Skip to main content</a>
      <aside className="workspace-sidebar atlas-nav">
        <nav className="atlas-rail" aria-label="Sections">
          <span className="atlas-rail-mark" aria-hidden="true"><GraduationCap size={20} /></span>
          {navGroups.map(({ group, items }) => { const GroupIcon = groupIcons[group]; return <button key={group} type="button" className={group === activeGroup ? "active" : ""} aria-label={groupLabels[group]} aria-current={group === activeGroup ? "true" : undefined} title={groupLabels[group]} onClick={() => { setPage(items[0].label); setQuery(""); setSelectedStudentId(null); }}><GroupIcon size={20} /><span>{railLabels[group]}</span></button>; })}
        </nav>
        <div className="atlas-panel">
          <div className="atlas-panel-head"><div className="workspace-brand"><strong>edu<span>manager</span></strong></div>
            <details className="atlas-account"><summary aria-label="Account and sign out"><span className="user-avatar">{(session.user.email?.[0] ?? "U").toUpperCase()}</span></summary>
              <div className="atlas-account-sheet" role="group" aria-label="Account"><strong>{session.user.email}</strong><small>{selectedSchool?.role.replaceAll("_", " ")}</small><small><ShieldCheck size={13} /> Secure school data</small><button type="button" onClick={onSignOut} disabled={signingOut}><LogOut size={16} /> Sign out</button></div>
            </details></div>
          <label className="workspace-school-switch workspace-school-select">
            <span className="school-mark"><School size={18} /></span><span className="school-switch-copy"><strong>Current school</strong>{selectedSchool && <span className="school-switch-name">{selectedSchool.name}</span>}<small>{selectedSchool ? `ID ${selectedSchool.schoolIdNumber} · ${selectedSchool.role.replaceAll("_", " ")}` : "Choose a school"}</small></span>
            <Select aria-label="Switch school" value={selectedSchoolId} onChange={(event) => { setSelectedSchoolId(event.target.value); setPage("Overview"); setSelectedStudentId(null); setQuery(""); setNotice(""); setError(""); }}>
              {schools.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}
            </Select>
          </label>
          <label className="atlas-nav-search"><Search size={16} /><input type="search" value={navQuery} onChange={(event) => setNavQuery(event.target.value)} placeholder="Find a page…" aria-label="Find a workspace page" />{navQuery && <button type="button" onClick={() => setNavQuery("")} aria-label="Clear page search"><X size={14} /></button>}</label>
          <div className="atlas-nav-results" aria-live="polite">
            {displayedNavGroups.length ? displayedNavGroups.map(({ group, items }) => <div className="workspace-nav-group" key={group}><span>{navQuery.trim() ? groupLabels[group] : groupLabels[activeGroup ?? group]}</span>{items.map(({ label, icon: Icon }) => <button key={label} className={page === label ? "active" : ""} aria-current={page === label ? "page" : undefined} onClick={() => { setPage(label); setQuery(""); setSelectedStudentId(null); setNavQuery(""); }}><Icon size={18} /><span>{label}</span></button>)}</div>) : <p className="atlas-nav-empty">No pages match “{navQuery}”. Try another search.</p>}
          </div>
          <div className="workspace-sidebar-bottom"><div className="workspace-secure"><ShieldCheck size={16} /><span>Secure school data</span></div><div className="workspace-user"><span className="user-avatar">{(session.user.email?.[0] ?? "U").toUpperCase()}</span><span><strong>{session.user.email}</strong><small>{selectedSchool?.role.replaceAll("_", " ")}</small></span><button onClick={onSignOut} disabled={signingOut} aria-label="Sign out"><LogOut size={17} /></button></div></div>
        </div>
      </aside>

      <main className="workspace-main">
        <header className="workspace-topbar"><div><span className="workspace-breadcrumb">{selectedSchool?.name ?? "School"}</span><span className="breadcrumb-divider">/</span><strong>{pageTitle}</strong></div><div className="workspace-top-actions"><span className="workspace-live"><i /> Live school data</span>{isPlatformFounder && <button onClick={() => window.location.assign(window.location.origin)}><ShieldCheck size={16} /> Control Centre</button>}{isPlatformFounder && <button onClick={() => { setShowFounderSchoolForm(value => !value); setCreateSchoolError(""); setCreateSchoolMessage(""); }}><Plus size={16} /> Create school</button>}<button className="workspace-signout-top" onClick={onSignOut} disabled={signingOut}><LogOut size={16} /> Sign out</button></div></header>
        <div className="workspace-content" id="workspace-main-content" tabIndex={-1} key={workspaceScope}>
          {subscriptionAccess?.accessMode === "grace" && <section className="subscription-access-banner is-grace" role="status">
            <div><strong>Your subscription has ended — your 7-day grace period is active.</strong><p>You still have full access. Renew by {graceEndDate} to avoid read-only access. Your school records will never be deleted for non-payment.</p></div>
            {canManage ? <button type="button" onClick={() => setPage("Subscription")}>Renew subscription</button> : <span>Ask your school owner or administrator to renew.</span>}
          </section>}
          {subscriptionAccess?.accessMode === "read_only" && <section className="subscription-access-banner is-read-only" role="alert">
            <div><strong>This school is now in read-only mode.</strong><p>Your subscription grace period has ended. You can still view and export records, but changes are paused until the subscription is renewed. Existing school data remains safe.</p></div>
            {canManage ? <button type="button" onClick={() => setPage("Subscription")}>Renew to restore access</button> : <span>Ask your school owner or administrator to renew.</span>}
          </section>}
          {canManage && subscriptionAccess?.accessMode === "full" && subscriptionAccess.studentLimit
            && studentUsagePercent >= 80 && <section className="subscription-access-banner is-limit" role="status">
              <div><strong>{studentUsagePercent >= 100 ? "Your active student count is above the plan limit." : `Student capacity is ${studentUsagePercent}% used.`}</strong><p>Your school has {subscriptionAccess.studentCount?.toLocaleString("en-MW") ?? 0} active students against a limit of {subscriptionAccess.studentLimit.toLocaleString("en-MW")} on the {subscriptionAccess.planName ?? "current"} plan. {studentUsagePercent >= 100 ? "There is no automatic charge or immediate lockout during the paid period. Choose a plan covering your current count before renewal." : "Review your plan before reaching the limit."}</p></div>
              <button type="button" onClick={() => setPage("Subscription")}>Review plan</button>
            </section>}
          {canManage && subscriptionAccess?.allowed === false && subscriptionAccess.reason === "subscription_missing"
            && <section className="subscription-access-banner is-read-only" role="alert">
              <div><strong>No active EduManager subscription is assigned.</strong><p>Choose a plan or contact Tambala Technologies to restore school access.</p></div>
              <button type="button" onClick={() => setPage("Subscription")}>View plans</button>
            </section>}
          {showFounderSchoolForm && isPlatformFounder && <section className="school-invitations-panel">
            <div className="school-invitations-heading"><span className="school-invitations-icon"><School size={18} /></span><div><strong>Create a school</strong><small>Only the school name and school type are required.</small></div></div>
            <form onSubmit={createSchool}>
              <label>School name<input required minLength={2} maxLength={160} value={newSchoolName} onChange={event => setNewSchoolName(event.target.value)} placeholder="Enter the official school name" /></label>
              <label>School type<Select value={newSchoolType} onChange={event => setNewSchoolType(event.target.value)}>
                <option value="government">Government</option><option value="private">Private</option>
                <option value="faith_based">Faith-based</option><option value="community">Community</option>
                <option value="international">International</option><option value="other">Other</option>
              </Select></label>
              {createSchoolError && <div className="invitation-error" role="alert">{createSchoolError}</div>}
              {createSchoolMessage && <div className="invitation-message" role="status">{createSchoolMessage}</div>}
              <button className="workspace-primary onboarding-submit" type="submit" disabled={creatingSchool || newSchoolName.trim().length < 2}>
                {creatingSchool ? "Creating school…" : "Create school"} <Plus size={16} />
              </button>
            </form>
          </section>}
          <section className="workspace-page-heading"><div><span className="workspace-eyebrow">SCHOOL WORKSPACE</span><h1>{page === "Overview" ? `Welcome to ${selectedSchool?.name ?? "your school"}` : page}</h1><p>{page === "Overview" ? "A clear view of your school's academic records and activity."  : page === "Students" ? "Manage student profiles and admission records." : page === "Attendance" ? "Manage student and staff attendance, review reports and prepare parent absence alerts." : page === "Finance" ? "Manage class fee structures, record payments and monitor student balances." : page === "Academics" ? "Set up academic years and terms for your school." : page === "Transfers" ? "Verify student identities and manage school-to-school transfer requests." : page === "Schedules" ? "Create and manage uniquely numbered school timetables and schedule entries." : page === "People & access" ? "Manage school members, invitations, roles and access privileges." : page === "Notices" ? "Create, publish and manage school announcements." : page === "Settings" ? "Manage official school details and protected configuration." : page === "Subjects" ? "Manage the school subject catalogue and assign subjects to classes." : page === "Staff" ? "Manage staff profiles and leave requests." : page === "Payroll" ? "Manage confidential staff compensation, payroll runs and payslips." : page === "Assessments" ? "Create assessments, enter marks and publish school results." : page === "Academic reports" ? "Review and export consolidated transcripts of published student assessment results." : page === "Reports" ? "Review student enrolments and submitted attendance across your school." : page === "Subscription" ? "View your school’s EduManager platform plan and subscription invoices." : page === "Platform billing" ? "Manage EduManager subscription plans and school billing status." : page === "Invitations" ? "Invite people to your school and review pending invitations." : "Organise classes, streams and capacity."}</p></div></section>
          {page === "Invitations" && <SchoolInvitations session={session} />}
           {page === "Subscription" && canManage && <PlatformBilling schoolId={selectedSchoolId} accessToken={session.access_token} mode="school" />}
           {page === "Platform billing" && isPlatformFounder && <PlatformBilling accessToken={session.access_token} mode="platform" />}
           
          {page === "People & access" && canManageMembers && <SchoolInvitations session={session} schoolId={selectedSchoolId} canManage={canManageMembers} />}

          {notice && <div className="workspace-notice" role="status">{notice}<button onClick={() => setNotice("")}><X size={15} /></button></div>}
          {state.status === "loading" && !["Subscription", "Platform billing"].includes(page) && <WorkspaceContentSkeleton />}
          {state.status === "error" && !["Subscription", "Platform billing"].includes(page) && <div className="workspace-error"><strong>We couldn't load your workspace</strong><p>{state.message}</p><button onClick={reload}>Try again</button></div>}

          {!canReadWorkspaceData && !overviewPlan.hasContent && page === "Overview" && <section className="workspace-onboarding-panel"><span className="workspace-eyebrow">YOUR SCHOOL ACCESS</span><h2>{selectedSchool?.role === "teacher" ? "Your teaching workspace" : selectedSchool?.role === "student" ? "Your student portal" : selectedSchool?.role === "guardian" ? "Your family portal" : "Your assigned workspace"}</h2><p>You are connected to {selectedSchool?.name}, but your current school permissions do not include access to the records shown in the other modules. EduManager will show your assigned classes, learning information or linked student records here when those role-specific tools are enabled.</p><div className="onboarding-checklist"><div className="complete"><span><ShieldCheck size={15} /></span><div><strong>School membership active</strong><small>Your access is limited to the permissions assigned by this school.</small></div></div><div><span>2</span><div><strong>Role-specific tools</strong><small>Only information authorised for your role will be displayed.</small></div></div></div></section>}

          {data && canReadWorkspaceData && !setupComplete && <section className="workspace-onboarding-panel"><span className="workspace-eyebrow">REQUIRED SCHOOL SETUP</span><h2>Finish setting up your school</h2><p>EduManager stays locked until you create an active academic year and at least one active class under that year. This ensures every student can be enrolled correctly.</p><div className="onboarding-checklist"><div className={activeYear ? "complete" : ""}><span>{activeYear ? "✓" : "1"}</span><div><strong>Academic year</strong><small>{activeYear ? activeYear.name : "Create the active academic year."}</small></div></div><div className={activeYear && data.classes.some((item) => item.status === "active" && item.academic_year_id === activeYear.id) ? "complete" : ""}><span>{activeYear && data.classes.some((item) => item.status === "active" && item.academic_year_id === activeYear.id) ? "✓" : "2"}</span><div><strong>First class</strong><small>{activeYear ? "Create an active class under this year." : "Available after the academic year is created."}</small></div></div></div><div className="onboarding-actions">{!activeYear && canWriteAcademics && <button className="workspace-primary" onClick={() => setModal("year")}><Plus size={16} /> Create academic year</button>}{activeYear && !data.classes.some((item) => item.status === "active" && item.academic_year_id === activeYear.id) && canWriteAcademics && <button className="workspace-primary" onClick={() => setModal("class")}><Plus size={16} /> Create first class</button>}</div>{!canManage && <p className="workspace-setup-help">Ask your school owner or administrator to complete this setup. Workspace modules remain unavailable until then.</p>}</section>}

          {data && canManage && canReadStudents && canWriteStudents && setupComplete && page === "Transfers" && <StudentTransfers schoolId={selectedSchoolId} canManage={canManage && canWriteStudents} onUpdated={reload} onOpenStudent={(studentId) => { setSelectedStudentId(studentId); setPage("Students"); }} />}
          {data && setupComplete && page === "Schedules" && <SchoolSchedules schoolId={selectedSchoolId} years={data.years} classes={data.classes} canManage={canWriteAcademics && (selectedSchool?.role === "school_owner" || selectedSchool?.role === "school_admin")} />}
          {data && page === "Attendance" && <Attendance userId={session.user.id} schoolId={selectedSchoolId} years={data.years} classes={data.classes} canWrite={permissions.includes("attendance:write")} canManageStaffAttendance={permissions.includes("users:manage") && permissions.includes("attendance:write")} onOpenStudent={canReadStudents ? (studentId) => { setSelectedStudentId(studentId); setPage("Students"); } : undefined} />}
          {data && page === "Finance" && <Finance schoolId={selectedSchoolId} accessToken={session.access_token} canRead={permissions.includes("finance:read")} canWrite={permissions.includes("finance:write")} manualOnly={subscriptionAccess?.planName?.toLowerCase().includes("basic") ?? false} students={data.students} years={data.years} classes={data.classes} enrolments={data.enrolments} onOpenStudent={canReadStudents ? (studentId) => { setSelectedStudentId(studentId); setPage("Students"); } : undefined} />}
          {page === "Notices" && canReadNotices && <Notices schoolId={selectedSchoolId} canRead={canReadNotices} canWrite={canWriteNotices} onNotify={setNotice} />}
          {page === "Settings" && canManageSettings && <SchoolSettings schoolId={selectedSchoolId} onNotify={setNotice} />}
          {page === "Staff" && canReadStaff && <StaffManagement schoolId={selectedSchoolId} canManage={canManageMembers} canRead={canReadStaff} canRequestLeave={canRequestStaffLeave} onNotify={setNotice} initialTab={staffEntryTab} />}
          {page === "Payroll" && canReadPayroll && <PayrollManagement schoolId={selectedSchoolId} canManage={canManagePayroll} canApprove={canApprovePayroll} onNotify={setNotice} />}

          {data && setupComplete && page === "Overview" && overviewPlan.hasContent && <OverviewDashboard
            key={workspaceScope} schoolId={selectedSchoolId} userId={session.user.id} accessToken={session.access_token} apiUrl={API_URL} permissions={permissions}
            years={data.years} terms={data.terms} classes={data.classes} students={data.students} enrolments={data.enrolments}
            availablePages={visibleNav.map((item) => item.label)}
            onNavigate={(label, target) => { setStaffEntryTab(label === "Staff" && target === "leave" ? "leave" : "directory"); setPage(label as Page); setQuery(""); setSelectedStudentId(null); }}
            onOpenStudent={(studentId) => { setPage("Students"); setSelectedStudentId(studentId); }}
            onRegisterStudent={canRegisterStudents ? () => setModal("student") : undefined} />}

          {data && setupComplete && page === "Students" && (selectedStudentId ? <StudentProfile finance={{accessToken:session.access_token,canRead:canReadFinance,canWrite:permissions.includes("finance:write"),manualOnly:subscriptionAccess?.planName?.toLowerCase().includes("basic") ?? false,students:data.students,enrolments:data.enrolments}} studentId={selectedStudentId} schoolId={selectedSchoolId} classes={data.classes} years={data.years} canEdit={canWriteStudents} onUpdated={reload} onBack={() => setSelectedStudentId(null)} /> : <section className="workspace-card workspace-list-card"><div className="workspace-card-heading"><div><h2>Student register</h2><p>{data.students.length} student records in this school</p></div><div className="finance-heading-actions"><button className="workspace-secondary" onClick={exportStudentsCsv} disabled={filteredStudents.length===0}><Download size={14}/> Export CSV</button>{canRegisterStudents && <button className="workspace-primary compact" onClick={() => setModal("student")}><Plus size={16} /> Register student</button>}</div></div>{canRegisterStudents && <StudentBulkImport schoolId={selectedSchoolId} classes={data.classes} years={data.years} students={data.students} onImported={reload} />}<div className="student-register-filters"><div className="workspace-search"><Search size={17} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search students" /></div><Select className="student-status-filter" value={studentStatusFilter} onChange={(event) => setStudentStatusFilter(event.target.value)} aria-label="Filter students by status"><option value="all">All statuses</option>{["applicant","active","transferred","withdrawn","graduated","archived"].map(status => <option key={status} value={status}>{status.charAt(0).toUpperCase()+status.slice(1)}</option>)}</Select>
              <Select className="student-status-filter" value={studentYearFilter} onChange={(event) => { setStudentYearFilter(event.target.value); setStudentClassFilter("all"); }} aria-label="Filter students by academic year"><option value="all">All academic years</option>{data.years.map(year => <option key={year.id} value={year.id}>{year.name}</option>)}</Select>
              <Select className="student-status-filter" value={studentClassFilter} onChange={(event) => setStudentClassFilter(event.target.value)} aria-label="Filter students by class"><option value="all">All classes</option>{studentYearClasses.map(item => <option key={item.id} value={item.id}>{item.name}{item.stream ? ` · ${item.stream}` : ""}</option>)}</Select>
              {(query || studentStatusFilter !== "all" || studentYearFilter !== "all" || studentClassFilter !== "all") && <button type="button" className="workspace-secondary" onClick={() => { setQuery(""); setStudentStatusFilter("all"); setStudentYearFilter("all"); setStudentClassFilter("all"); }}>Clear filters</button>}
            </div>
            {filteredStudents.length ? <div className="workspace-table-wrap"><table className="table-stack"><thead><tr><th>STUDENT</th><th>STUDENT ID</th><th>ADMISSION NO.</th><th>DATE OF BIRTH</th><th>ADMISSION DATE</th><th>STATUS</th></tr></thead><tbody>{filteredStudents.map((student) => <tr key={student.id}><td data-primary="true"><button className="workspace-student-link" onClick={() => setSelectedStudentId(student.id)}>{displayName(student)}</button></td><td data-label="Student ID">{student.student_id_number}</td><td data-label="Admission no.">{student.admission_number}</td><td data-label="Date of birth">{formatDate(student.date_of_birth)}</td><td data-label="Admitted">{formatDate(student.admission_date)}</td><td data-label="Status"><span className={`record-status status-${student.status}`}>{student.status}</span></td></tr>)}</tbody></table></div> : <EmptyState title={query || studentStatusFilter !== "all" || studentYearFilter !== "all" || studentClassFilter !== "all" ? "No matching students" : "No students registered yet"} detail={query || studentStatusFilter !== "all" || studentYearFilter !== "all" || studentClassFilter !== "all" ? "Try changing or clearing your filters." : "Student records added here will belong to this school."} action={!query && studentStatusFilter === "all" && studentYearFilter === "all" && studentClassFilter === "all" && canRegisterStudents ? () => setModal("student") : undefined} actionLabel="Register student" />}</section>)}

          {data && setupComplete && page === "Academics" && <div className="workspace-academic-grid"><section className="workspace-card"><div className="workspace-card-heading"><div><h2>Academic years</h2><p>Define the school's academic calendar</p></div>{canWriteAcademics && <button className="workspace-primary compact" onClick={() => setModal("year")}><Plus size={15} /> Add year</button>}</div>{data.years.length ? <div className="workspace-record-list">{data.years.map((year) => <article key={year.id}><div><strong>{year.name}</strong><small>{formatDate(year.starts_on)} – {formatDate(year.ends_on)}</small></div><span className={`record-status status-${year.status}`}>{year.status}</span></article>)}</div> : <EmptyState title="No academic years yet" detail="Create an academic year before setting up terms and classes." action={canWriteAcademics ? () => setModal("year") : undefined} actionLabel="Add academic year" />}</section>
            <section className="workspace-card"><div className="workspace-card-heading"><div><h2>Academic terms</h2><p>Terms within each academic year</p></div>{canWriteAcademics && <button className="workspace-primary compact" disabled={!data.years.length} onClick={() => setModal("term")}><Plus size={15} /> Add term</button>}</div>{data.terms.length ? <div className="workspace-record-list">{data.terms.map((term) => <article key={term.id}><div><strong>{term.name}</strong><small>{data.years.find((year) => year.id === term.academic_year_id)?.name ?? "Academic year"} · {formatDate(term.starts_on)} – {formatDate(term.ends_on)}</small></div><span className={`record-status status-${term.status}`}>{term.status}</span></article>)}</div> : <EmptyState title="No academic terms yet" detail="Add terms after creating an academic year." action={canWriteAcademics && data.years.length ? () => setModal("term") : undefined} actionLabel="Add term" />}</section></div>}

          {data && page === "Subjects" && <AcademicSubjects schoolId={selectedSchoolId} years={data.years} classes={data.classes} canWrite={canWriteAcademics && (selectedSchool?.role === "school_owner" || selectedSchool?.role === "school_admin")} onNotify={setNotice} />}
          {data && page === "Assessments" && <Assessments schoolId={selectedSchoolId} years={data.years} terms={data.terms} classes={data.classes} canWrite={canWriteAcademics} canManage={canManageMembers} onNotify={setNotice} onOpenStudent={canReadStudents ? (studentId) => { setSelectedStudentId(studentId); setPage("Students"); } : undefined} />}
           {data && page === "Academic reports" && <AcademicReports schoolId={selectedSchoolId} schoolName={selectedSchool?.name ?? "School"} students={data.students} years={data.years} terms={data.terms} canRead={canReadAcademics} onOpenStudent={canReadStudents ? (studentId) => { setSelectedStudentId(studentId); setPage("Students"); } : undefined} />}
            {data && page === "Reports" && <SchoolReports schoolId={selectedSchoolId} classes={data.classes} students={data.students} enrolments={data.enrolments} years={data.years} canReadStudents={canReadStudents} canReadAttendance={canReadAttendance} canReadFinance={canReadFinance} canReadPayroll={canReadPayroll} />}

          {data && setupComplete && page === "Classes" && <section className="workspace-card"><div className="workspace-card-heading"><div><h2>Classes & streams</h2><p>{data.classes.length} classes configured</p></div>{canWriteAcademics && <button className="workspace-primary compact" disabled={!data.years.length} onClick={() => setModal("class")}><Plus size={15} /> Add class</button>}</div>{data.classes.length ? <div className="workspace-class-grid">{data.classes.map((schoolClass) => <article key={schoolClass.id}><span className="class-icon"><School size={19} /></span><strong>{schoolClass.name}</strong><small>{[schoolClass.level_code, schoolClass.stream].filter(Boolean).join(" · ") || "No stream specified"}</small><div><span>{schoolClass.capacity === null ? "Capacity not set" : `Capacity: ${schoolClass.capacity}`}</span><span className={`record-status status-${schoolClass.status}`}>{schoolClass.status}</span></div></article>)}</div> : <EmptyState title="No classes configured" detail="Create an academic year first, then add the classes your school uses." action={canWriteAcademics && data.years.length ? () => setModal("class") : undefined} actionLabel="Add class" />}</section>}

          <footer className="workspace-footer"><span>© {new Date().getFullYear()} EduManager · A Tambala Technologies product</span><span><ShieldCheck size={14} /> School records are protected by membership checks and database policies.</span></footer>
        </div>
      </main>

      {modal && <div className="workspace-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) { setModal(null); setError(""); } }}><section className="workspace-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div className="workspace-modal-heading"><div><span className="workspace-eyebrow">SCHOOL RECORDS</span><h2 id="modal-title">{modal === "student" ? "Register a student" : modal === "year" ? "Add academic year" : modal === "term" ? "Add academic term" : "Add a class"}</h2></div><button onClick={() => { setModal(null); setError(""); }} aria-label="Close"><X size={19} /></button></div>
        {error && <div className="workspace-form-error" role="alert">{error}</div>}
        <form onSubmit={saveRecord}>
          {modal === "student" && <>
            <div className="workspace-form-section"><strong>Student details</strong><span>Both student numbers are generated automatically after a successful registration.</span></div>
            <div className="workspace-form-row"><label>First name *<input name="first_name" required maxLength={80} /></label><label>Last name *<input name="last_name" required maxLength={80} /></label></div>
            <label>Other names<input name="other_names" maxLength={100} /></label>
            <div className="workspace-form-row"><label>Date of birth<input name="date_of_birth" type="date" /></label><label>Admission date *<input name="admission_date" type="date" required defaultValue={localDate()} /></label></div>
            <div className="workspace-form-row"><label>Sex<Select name="sex" defaultValue=""><option value="">Select (optional)</option><option value="Female">Female</option><option value="Male">Male</option><option value="Prefer not to say">Prefer not to say</option></Select></label><label>Nationality<input name="nationality" maxLength={80} placeholder="e.g. Malawian" /></label></div>
            <div className="workspace-form-section"><strong>Home and contact information</strong><span>Optional details help the school keep an accurate student record.</span></div>
            <div className="workspace-form-row"><label>District<input name="district" maxLength={80} /></label><label>Traditional authority<input name="traditional_authority" maxLength={100} /></label></div>
            <div className="workspace-form-row"><label>Village / area<input name="village" maxLength={100} /></label><label>Residential address<input name="residential_address" maxLength={200} /></label></div>
            <div className="workspace-form-row"><label>Student phone<input name="student_phone" type="tel" maxLength={40} /></label><label>Student email<input name="student_email" type="email" maxLength={254} /></label></div>
            <label>Previous school<input name="previous_school" maxLength={160} /></label>
            <div className="workspace-form-section"><strong>Parent / guardian 1</strong><span>At least one parent or guardian is recommended.</span></div>
            <label>Full name<input name="guardian_1_name" maxLength={160} /></label>
            <div className="workspace-form-row"><label>Relationship<input name="guardian_1_relationship" maxLength={60} placeholder="e.g. Mother, Father, Guardian" /></label><label>Phone number<input name="guardian_1_phone" type="tel" maxLength={40} /></label></div>
            <label>Email address<input name="guardian_1_email" type="email" maxLength={254} /></label>
            <div className="workspace-form-section"><strong>Alternative contact (optional)</strong><span>Useful when the primary guardian cannot be reached.</span></div>
            <label>Full name<input name="guardian_2_name" maxLength={160} /></label>
            <div className="workspace-form-row"><label>Relationship<input name="guardian_2_relationship" maxLength={60} /></label><label>Phone number<input name="guardian_2_phone" type="tel" maxLength={40} /></label></div>
            <label>Email address<input name="guardian_2_email" type="email" maxLength={254} /></label>
            <div className="workspace-form-section"><strong>Required class placement</strong><span>Every student must be assigned to an active class and academic year before registration.</span></div>
            <div className="workspace-form-row"><label>Academic year *<Select name="academic_year_id" required value={studentAcademicYearId || (data?.years.find((year) => year.status === "active")?.id ?? "")} onChange={(event) => setStudentAcademicYearId(event.target.value)}><option value="" disabled>Select academic year</option>{data?.years.filter((year) => year.status === "active").map((year) => <option key={year.id} value={year.id}>{year.name}</option>)}</Select></label><label>Class *<Select name="class_id" required defaultValue=""><option value="" disabled>Select class</option>{data?.classes.filter((item) => item.status === "active" && item.academic_year_id === (studentAcademicYearId || activeYear?.id)).map((item) => <option key={item.id} value={item.id}>{item.name}{item.stream ? ` · ${item.stream}` : ""}</option>)}</Select></label></div>
          </>}
          {modal === "year" && <><label>Academic year name<input name="name" required placeholder="e.g. 2027 Academic Year" maxLength={80} /></label><div className="workspace-form-row"><label>Start date<input name="starts_on" type="date" required /></label><label>End date<input name="ends_on" type="date" required /></label></div></>}
          {modal === "term" && <><label>Academic year<Select name="academic_year_id" required defaultValue=""><option value="" disabled>Select academic year</option>{data?.years.map((year) => <option key={year.id} value={year.id}>{year.name}</option>)}</Select></label><label>Term name<input name="name" required placeholder="e.g. Term 1" maxLength={80} /></label><div className="workspace-form-row"><label>Start date<input name="starts_on" type="date" required /></label><label>End date<input name="ends_on" type="date" required /></label></div></>}
          {modal === "class" && <><label>Academic year<Select name="academic_year_id" required defaultValue={activeYear?.id ?? ""}><option value="" disabled>Select active academic year</option>{data?.years.filter((year) => year.status === "active").map((year) => <option key={year.id} value={year.id}>{year.name}</option>)}</Select></label><label>Class name<input name="name" required placeholder="e.g. Standard 1" maxLength={80} /></label><div className="workspace-form-row"><label>Level code (optional)<input name="level_code" placeholder="e.g. STD1" maxLength={30} /></label><label>Stream (optional)<input name="stream" placeholder="e.g. North" maxLength={40} /></label></div><label>Capacity (optional)<input name="capacity" type="number" min="1" max="500" /></label></>}
          <div className="workspace-modal-actions"><button type="button" className="workspace-secondary" onClick={() => { setModal(null); setError(""); }}>Cancel</button><button type="submit" className="workspace-primary" disabled={saving}>{saving ? "Saving…" : "Save record"}</button></div>
        </form>
      </section></div>}
    </div>
  );
}

function EmptyState({ title, detail, action, actionLabel }: { title: string; detail: string; action?: () => void; actionLabel?: string }) {
  return <div className="workspace-empty"><span><BookOpen size={21} /></span><strong>{title}</strong><p>{detail}</p>{action && <button onClick={action}><Plus size={15} />{actionLabel ?? "Add record"}</button>}</div>;
}
