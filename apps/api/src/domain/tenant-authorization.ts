import type { FastifyRequest } from "fastify";

export const TENANT_SCHOOL_ROLES = [
  "school_owner", "school_admin", "school_staff", "teacher", "student", "guardian",
] as const;
export type TenantSchoolRole = typeof TENANT_SCHOOL_ROLES[number];

export interface TenantRequestContext {
  userId: string;
  schoolId: string;
  membershipId: string;
  role: TenantSchoolRole;
  permissions?: string[];
}

export type TenantContextResolver = (input: {
  authenticatedUserId: string;
  requestedSchoolId: string;
  accessToken?: string;
}) => Promise<unknown>;

declare module "fastify" {
  interface FastifyRequest {
    tenantContext: TenantRequestContext | null;
  }
}

function isNonBlankCanonicalString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

export function parseTenantRequestContext(
  value: unknown,
  expectedUserId: string,
  requestedSchoolId: string,
): TenantRequestContext | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  try {
    const candidate = value as Record<string, unknown>;
    const userId = candidate.userId;
    const schoolId = candidate.schoolId;
    const membershipId = candidate.membershipId;
    const role = candidate.role;
    const permissions = candidate.permissions;
    if (!isNonBlankCanonicalString(userId) || !isNonBlankCanonicalString(schoolId)
      || !isNonBlankCanonicalString(membershipId) || userId !== expectedUserId
      || schoolId !== requestedSchoolId || typeof role !== "string"
      || !TENANT_SCHOOL_ROLES.includes(role as TenantSchoolRole)
      || (permissions !== undefined && (!Array.isArray(permissions) || permissions.some(item => typeof item !== "string")))) return null;
    return { userId, schoolId, membershipId, role: role as TenantSchoolRole, ...(Array.isArray(permissions) ? { permissions: [...permissions] as string[] } : {}) };
  } catch {
    return null;
  }
}
