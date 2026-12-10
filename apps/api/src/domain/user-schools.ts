import type { TenantSchoolRole } from "./tenant-authorization.js";

export interface UserSchool {
  id: string;
  name: string;
  slug: string;
  schoolIdNumber: string;
  role: TenantSchoolRole;
  countryCode: string;
  timezone: string;
  status: "provisioning" | "active" | "suspended" | "archived";
}

export type UserSchoolsReader = (userId: string, accessToken?: string) => Promise<unknown>;

const ROLES: readonly string[] = ["school_owner", "school_admin", "school_staff", "teacher", "student", "guardian"];
const STATUSES: readonly string[] = ["provisioning", "active", "suspended", "archived"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && value.trim() === value;
}

export function parseUserSchools(value: unknown): UserSchool[] | null {
  if (!Array.isArray(value) || value.length > 1000) return null;
  const schools: UserSchool[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const id = entry.id, name = entry.name, slug = entry.slug;
    const schoolIdNumber = entry.schoolIdNumber;
    const role = entry.role, countryCode = entry.countryCode;
    const timezone = entry.timezone, status = entry.status;
    if (!canonicalText(id, 128) || !canonicalText(name, 160)
      || !canonicalText(slug, 63) || !/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/.test(slug)
      || !canonicalText(schoolIdNumber, 12) || !/^SCH-\d{8}$/.test(schoolIdNumber)
      || typeof role !== "string" || !ROLES.includes(role)
      || typeof countryCode !== "string" || !/^[A-Z]{2}$/.test(countryCode)
      || !canonicalText(timezone, 64) || typeof status !== "string" || !STATUSES.includes(status)) return null;
    schools.push({ id, name, slug, schoolIdNumber, role: role as TenantSchoolRole, countryCode, timezone, status: status as UserSchool["status"] });
  }
  return schools;
}
