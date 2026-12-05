import { useEffect, useMemo, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { BookOpen, CalendarDays, GraduationCap, LogOut, School, ShieldCheck } from "lucide-react";
import "./workspace.css";

export type SchoolMembership = {
  id: string;
  name: string;
  slug: string;
  role: string;
  countryCode: string;
  timezone: string;
  status: string;
};

type AcademicYear = { id: string; name: string; starts_on: string | null; ends_on: string | null; status: string };
type AcademicTerm = { id: string; name: string; academic_year_id: string; starts_on: string | null; ends_on: string | null; status: string };
type SchoolClass = { id: string; name: string; level_code: string | null; stream: string | null; capacity: number | null; status: string };
type WorkspaceData = { years: AcademicYear[]; terms: AcademicTerm[]; classes: SchoolClass[] };
type LoadState =
  | { status: "idle" | "loading" }
  | { status: "ready"; data: WorkspaceData }
  | { status: "error"; message: string };

const API_URL = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function parseAcademicYear(value: unknown): AcademicYear | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string" || typeof value.status !== "string") return null;
  return { id: value.id, name: value.name, starts_on: optionalString(value.starts_on), ends_on: optionalString(value.ends_on), status: value.status };
}

function parseAcademicTerm(value: unknown): AcademicTerm | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string" || typeof value.academic_year_id !== "string" || typeof value.status !== "string") return null;
  return { id: value.id, name: value.name, academic_year_id: value.academic_year_id, starts_on: optionalString(value.starts_on), ends_on: optionalString(value.ends_on), status: value.status };
}

function parseSchoolClass(value: unknown): SchoolClass | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string" || typeof value.status !== "string") return null;
  return {
    id: value.id,
    name: value.name,
    level_code: optionalString(value.level_code),
    stream: optionalString(value.stream),
    capacity: typeof value.capacity === "number" && Number.isFinite(value.capacity) ? value.capacity : null,
    status: value.status,
  };
}

function parseRows<T>(payload: unknown, parseRow: (value: unknown) => T | null): T[] {
  if (!isRecord(payload) || !Array.isArray(payload.data)) throw new Error("The school data response was incomplete.");
  const rows = payload.data.map(parseRow);
  if (rows.some((row) => row === null)) throw new Error("The school data response contained an invalid record.");
  return rows as T[];
}

const SCHOOL_RECORD_PAGE_SIZE = 100;
const SCHOOL_RECORD_MAX_ROWS = 10_000;

async function loadResource<T>(
  schoolId: string,
  resource: string,
  accessToken: string,
  parseRow: (value: unknown) => T | null,
): Promise<T[]> {
  const records: T[] = [];
  for (let offset = 0; offset < SCHOOL_RECORD_MAX_ROWS; offset += SCHOOL_RECORD_PAGE_SIZE) {
    const response = await fetch(
      `${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/records/${resource}?limit=${SCHOOL_RECORD_PAGE_SIZE}&offset=${offset}`,
      {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
        cache: "no-store",
      },
    );
    if (response.status === 401) throw new Error("Your session has expired. Sign out and sign in again.");
    if (response.status === 403) throw new Error("Your school membership does not currently allow access to academic records.");
    if (response.status === 503) throw new Error("School data is temporarily unavailable. Please try again shortly.");
    if (!response.ok) throw new Error("EduManager could not load this school's academic records.");

    const page = parseRows(await response.json() as unknown, parseRow);
    records.push(...page);
    if (page.length < SCHOOL_RECORD_PAGE_SIZE) return records;
  }

  const probe = await fetch(
    `${API_URL}/api/v1/schools/${encodeURIComponent(schoolId)}/records/${resource}?limit=1&offset=${SCHOOL_RECORD_MAX_ROWS}`,
    {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      cache: "no-store",
    },
  );
  if (probe.status === 401) throw new Error("Your session has expired. Sign out and sign in again.");
  if (probe.status === 403) throw new Error("Your school membership does not currently allow access to academic records.");
  if (probe.status === 503) throw new Error("School data is temporarily unavailable. Please try again shortly.");
  if (!probe.ok) throw new Error("EduManager could not load this school's academic records.");
  if (parseRows(await probe.json() as unknown, parseRow).length > 0) {
    throw new Error("This school has more than 10,000 records in one section. The workspace stopped rather than showing incomplete totals.");
  }
  return records;
}

function formatDate(value: string | null): string {
  if (!value) return "Not set";
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("en-MW", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Blantyre" }).format(date);
}

export default function SchoolWorkspace({
  session,
  schools,
  onSignOut,
  signingOut,
}: {
  session: Session;
  schools: SchoolMembership[];
  onSignOut: () => void;
  signingOut: boolean;
}) {
  const [selectedSchoolId, setSelectedSchoolId] = useState(schools[0]?.id ?? "");
  const [loadState, setLoadState] = useState<LoadState>({ status: "idle" });
  const [retryCount, setRetryCount] = useState(0);
  const selectedSchool = useMemo(() => schools.find((school) => school.id === selectedSchoolId) ?? null, [schools, selectedSchoolId]);

  useEffect(() => {
    if (!selectedSchoolId || !session.access_token) {
      setLoadState({ status: "idle" });
      return;
    }
    let active = true;
    setLoadState({ status: "loading" });
    Promise.all([
      loadResource(selectedSchoolId, "academic-years", session.access_token, parseAcademicYear),
      loadResource(selectedSchoolId, "academic-terms", session.access_token, parseAcademicTerm),
      loadResource(selectedSchoolId, "classes", session.access_token, parseSchoolClass),
    ]).then(([years, terms, classes]) => {
      if (active) setLoadState({ status: "ready", data: { years, terms, classes } });
    }).catch((error: unknown) => {
      if (active) setLoadState({ status: "error", message: error instanceof Error ? error.message : "Unable to load this school's workspace." });
    });
    return () => { active = false; };
  }, [selectedSchoolId, session.access_token, retryCount]);

  const data = loadState.status === "ready" ? loadState.data : null;

  return (
    <main className="workspace-page">
      <header className="workspace-topbar">
        <div className="workspace-brand"><span><GraduationCap size={22} /></span><strong>edu<span>manager</span></strong></div>
        <div className="workspace-account">
          <span>{session.user.email}</span>
          <button type="button" onClick={onSignOut} disabled={signingOut}><LogOut size={16} />{signingOut ? "Signing out…" : "Sign out"}</button>
        </div>
      </header>

      <div className="workspace-content">
        {schools.length === 0 ? (
          <section className="workspace-empty-account">
            <span className="workspace-icon"><ShieldCheck size={25} /></span>
            <p className="workspace-eyebrow">ACCOUNT VERIFIED</p>
            <h1>Your account is ready.</h1>
            <p>No active school membership is linked to this account yet. Your school workspace will appear here after the trusted onboarding process is completed.</p>
            <button type="button" className="workspace-signout" onClick={onSignOut} disabled={signingOut}>{signingOut ? "Signing out…" : "Sign out"}</button>
          </section>
        ) : (
          <>
            <section className="workspace-heading">
              <div>
                <p className="workspace-eyebrow">SECURE SCHOOL WORKSPACE</p>
                <h1>{selectedSchool?.name ?? "Choose a school"}</h1>
                <p>Academic records available to your verified school membership.</p>
              </div>
              <div className="workspace-school-controls">
                {schools.length > 1 ? (
                  <label>School
                    <select value={selectedSchoolId} onChange={(event) => setSelectedSchoolId(event.target.value)}>
                      {schools.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}
                    </select>
                  </label>
                ) : selectedSchool ? <div className="workspace-role"><School size={16} /><span>{selectedSchool.role.replaceAll("_", " ")}</span></div> : null}
                {selectedSchool && <small>{selectedSchool.countryCode} · {selectedSchool.timezone}</small>}
              </div>
            </section>

            {loadState.status === "loading" && <div className="workspace-state" role="status">Loading school records securely…</div>}
            {loadState.status === "error" && (
              <div className="workspace-error" role="alert">
                <strong>Workspace data could not be loaded</strong>
                <p>{loadState.message}</p>
                <button type="button" onClick={() => setRetryCount((value) => value + 1)}>Try again</button>
              </div>
            )}
            {data && (
              <>
                <section className="workspace-stats" aria-label="Academic record totals">
                  <article><span><CalendarDays size={17} /></span><strong>{data.years.length}</strong><small>Academic years</small></article>
                  <article><span><BookOpen size={17} /></span><strong>{data.terms.length}</strong><small>Academic terms</small></article>
                  <article><span><School size={17} /></span><strong>{data.classes.length}</strong><small>Classes & streams</small></article>
                </section>

                <section className="workspace-panels">
                  <article className="workspace-panel">
                    <div className="workspace-panel-heading"><div><h2>Academic years</h2><p>School calendar years</p></div><span>{data.years.length}</span></div>
                    {data.years.length === 0 ? <p className="workspace-no-records">No academic years have been configured for this school yet.</p> : (
                      <ul>{data.years.map((year) => <li key={year.id}><span><strong>{year.name}</strong><small>{formatDate(year.starts_on)} – {formatDate(year.ends_on)}</small></span><em>{year.status.replaceAll("_", " ")}</em></li>)}</ul>
                    )}
                  </article>
                  <article className="workspace-panel">
                    <div className="workspace-panel-heading"><div><h2>Academic terms</h2><p>Terms within academic years</p></div><span>{data.terms.length}</span></div>
                    {data.terms.length === 0 ? <p className="workspace-no-records">No academic terms have been configured for this school yet.</p> : (
                      <ul>{data.terms.map((term) => {
                        const year = data.years.find((item) => item.id === term.academic_year_id);
                        return <li key={term.id}><span><strong>{term.name}</strong><small>{year?.name ?? "Academic year"} · {formatDate(term.starts_on)} – {formatDate(term.ends_on)}</small></span><em>{term.status.replaceAll("_", " ")}</em></li>;
                      })}</ul>
                    )}
                  </article>
                </section>

                <section className="workspace-panel workspace-classes">
                  <div className="workspace-panel-heading"><div><h2>Classes & streams</h2><p>School class structure</p></div><span>{data.classes.length}</span></div>
                  {data.classes.length === 0 ? <p className="workspace-no-records">No classes have been configured for this school yet.</p> : (
                    <div className="workspace-class-grid">{data.classes.map((schoolClass) => <article key={schoolClass.id}><strong>{schoolClass.name}</strong><small>{[schoolClass.level_code, schoolClass.stream].filter(Boolean).join(" · ") || "Class details not set"}</small><span>{schoolClass.capacity === null ? "Capacity not set" : `Capacity ${schoolClass.capacity}`} · {schoolClass.status.replaceAll("_", " ")}</span></article>)}</div>
                  )}
                </section>
              </>
            )}
            <p className="workspace-security-note"><ShieldCheck size={15} /> Every record request is re-authorised by the API and Supabase row-level security for the selected school. No sample records are shown.</p>
          </>
        )}
      </div>
    </main>
  );
}
