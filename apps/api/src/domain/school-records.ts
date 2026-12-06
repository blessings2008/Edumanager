import type { TenantRequestContext, TenantSchoolRole } from "./tenant-authorization.js";

export const SCHOOL_RECORD_RESOURCES = [
  "academic-years",
  "academic-terms",
  "classes",
  "students",
  "guardians",
  "student-guardians",
  "enrolments",
] as const;

export type SchoolRecordResource = typeof SCHOOL_RECORD_RESOURCES[number];

export interface SchoolRecordPage {
  limit: number;
  offset: number;
}

export type SchoolRecordsReader = (
  context: TenantRequestContext,
  accessToken: string | undefined,
  resource: SchoolRecordResource,
  page: SchoolRecordPage,
) => Promise<unknown>;

const SCHOOL_RECORD_READ_ROLES: readonly TenantSchoolRole[] = [
  "school_owner", "school_admin", "school_staff",
];

export function canReadSchoolRecords(role: TenantSchoolRole, permissions?: readonly string[]): boolean {
  if (permissions) return permissions.includes("students:read") || permissions.includes("academics:read");
  return SCHOOL_RECORD_READ_ROLES.includes(role);
}

export function parseSchoolRecordResource(value: unknown): SchoolRecordResource | null {
  return typeof value === "string"
    && (SCHOOL_RECORD_RESOURCES as readonly string[]).includes(value)
    ? value as SchoolRecordResource
    : null;
}

function parseInteger(value: unknown, fallback: number, minimum: number, maximum: number): number | null {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : null;
}

export function parseSchoolRecordPage(value: unknown): SchoolRecordPage | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const query = value as Record<string, unknown>;
  const limit = parseInteger(query.limit, 50, 1, 100);
  const offset = parseInteger(query.offset, 0, 0, 1_000_000);
  if (limit === null || offset === null) return null;
  return { limit, offset };
}
