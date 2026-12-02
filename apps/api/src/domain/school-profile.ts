import type { TenantRequestContext, TenantSchoolRole } from "./tenant-authorization.js";

export const SCHOOL_PROFILE_STATUSES = ["provisioning", "active", "suspended", "archived"] as const;
export type SchoolProfileStatus = typeof SCHOOL_PROFILE_STATUSES[number];

export interface SchoolProfile {
  id: string;
  name: string;
  slug: string;
  countryCode: string;
  timezone: string;
  status: SchoolProfileStatus;
}

/** The token is request-local and is used only to make an RLS-scoped Supabase request. */
export type SchoolProfileReader = (context: TenantRequestContext, accessToken?: string) => Promise<unknown>;

const SCHOOL_PROFILE_READ_ROLES: readonly TenantSchoolRole[] = ["school_owner", "school_admin", "school_staff", "teacher"];
export function canReadSchoolProfile(role: TenantSchoolRole): boolean {
  return SCHOOL_PROFILE_READ_ROLES.includes(role);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  try { return typeof value === "object" && value !== null && !Array.isArray(value); }
  catch { return false; }
}
function isCanonicalText(value: unknown, maximumLength: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maximumLength && value.trim() === value;
}

export function parseSchoolProfile(value: unknown, expectedSchoolId: string): SchoolProfile | null {
  try {
    if (!isRecord(value)) return null;
    const id = value.id, name = value.name, slug = value.slug;
    const countryCode = value.countryCode, timezone = value.timezone, status = value.status;
    if (!isCanonicalText(id, 128) || id !== expectedSchoolId
      || !isCanonicalText(name, 160) || !isCanonicalText(slug, 63)
      || !/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/.test(slug)
      || typeof countryCode !== "string" || !/^[A-Z]{2}$/.test(countryCode)
      || !isCanonicalText(timezone, 64) || typeof status !== "string"
      || !(SCHOOL_PROFILE_STATUSES as readonly string[]).includes(status)) return null;
    return { id, name, slug, countryCode, timezone, status: status as SchoolProfileStatus };
  } catch { return null; }
}
