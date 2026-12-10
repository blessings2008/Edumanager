import type { FastifyRequest } from "fastify";
import type { AuthenticationAdapter } from "../domain/authentication.js";
import type { TenantContextResolver } from "../domain/tenant-authorization.js";
import type { SchoolProfileReader } from "../domain/school-profile.js";
import type { SchoolRecordResource, SchoolRecordsReader } from "../domain/school-records.js";
import type { UserSchoolsReader } from "../domain/user-schools.js";
import { resolveSubscriptionEntitlements, type AddonCode } from "../domain/subscription-entitlements.js";

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface SupabaseAdapterConfig {
  url: string;
  publishableKey: string;
  secretKey?: string;
  fetcher?: FetchLike;
}

function bearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (typeof header !== "string") return null;
  const match = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(header);
  return match?.[1] ?? null;
}

function isUuid(value: unknown): value is string {
  return typeof value === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function createDataApi(config: SupabaseAdapterConfig) {
  const base = config.url.replace(/\/$/, "");
  const fetcher = config.fetcher ?? fetch;

  async function request<T>(path: string, accessToken: string | null, init: { method?: "GET" | "POST"; body?: string; apiKey?: string } = {}): Promise<T> {
    const response = await fetcher(new URL(path, base), {
      method: init.method ?? "GET",
      headers: {
        apikey: init.apiKey ?? config.publishableKey,
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
      ...(init.body ? { body: init.body } : {}),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw Object.assign(new Error("Supabase request was not authorized."), { statusCode: response.status });
      }
      throw new Error("Supabase data request failed.");
    }
    return await response.json() as T;
  }

  return { request };
}

/**
 * Supabase Auth is checked on the server, then the verified Auth subject is
 * mapped to the application's own active user row through RLS-protected
 * PostgREST. No service-role or database password is used.
 */
export function createSupabaseAuthenticationAdapter(config: SupabaseAdapterConfig): AuthenticationAdapter {
  const api = createDataApi(config);
  return async (request) => {
    const accessToken = bearerToken(request);
    if (!accessToken) return null;

    const authResponse = await (config.fetcher ?? fetch)(new URL("/auth/v1/user", config.url), {
      method: "GET",
      headers: {
        apikey: config.publishableKey,
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(8000),
    });
    if (authResponse.status === 401 || authResponse.status === 403) return null;
    if (!authResponse.ok) throw new Error("Supabase Auth verification failed.");

    const authUser: unknown = await authResponse.json();
    if (!isRecord(authUser) || !isUuid(authUser.id)) return null;

    const params = new URLSearchParams({
      select: "id,status",
      auth_user_id: `eq.${authUser.id}`,
      limit: "2",
    });
    const rows = await api.request<unknown>(`/rest/v1/users?${params.toString()}`, accessToken);
    if (!Array.isArray(rows) || rows.length !== 1 || !isRecord(rows[0])) return null;
    const userId = rows[0].id;
    const status = rows[0].status;
    if (!isUuid(userId) || status !== "active") return null;

    return { userId, userStatus: "active", accessToken };
  };
}

/**
 * Global platform administrator lookup uses the server-only secret key.
 * The caller's Supabase Auth identity is verified before this resolver runs.
 * School roles and user-editable JWT metadata are never consulted.
 */
export function createSupabasePlatformAdministratorResolver(config: SupabaseAdapterConfig): (userId: string) => Promise<boolean> {
  if (!config.secretKey) {
    return async () => { throw new Error("Platform administrator lookup requires a server-only Supabase secret key."); };
  }
  const base = config.url.replace(/\/$/, "");
  const fetcher = config.fetcher ?? fetch;
  return async (userId) => {
    if (!isUuid(userId)) return false;
    const params = new URLSearchParams({
      select: "user_id,status",
      user_id: `eq.${userId}`,
      status: "eq.active",
      limit: "2",
    });
    const response = await fetcher(new URL(`/rest/v1/platform_administrators?${params.toString()}`, base), {
      method: "GET",
      headers: {
        apikey: config.secretKey!,
        Authorization: `Bearer ${config.secretKey!}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("Platform administrator lookup failed.");
    const rows: unknown = await response.json();
    return Array.isArray(rows) && rows.length === 1 && isRecord(rows[0])
      && rows[0].user_id === userId && rows[0].status === "active";
  };
}

function platformAdminRequest(config: SupabaseAdapterConfig, path: string, method: "POST" | "PATCH", body: Record<string, unknown>): Promise<boolean> {
  if (!config.secretKey) throw new Error("Platform administrator management requires a server-only Supabase secret key.");
  const fetcher = config.fetcher ?? fetch;
  return (async () => {
    const response = await fetcher(new URL(path, config.url), {
      method,
      headers: {
        apikey: config.secretKey!,
        Authorization: `Bearer ${config.secretKey!}`,
        Accept: "application/json",
        "Content-Type": "application/json",
        Prefer: method === "POST" ? "resolution=merge-duplicates,return=representation" : "return=representation",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("Platform administrator management request failed.");
    const rows: unknown = await response.json();
    return Array.isArray(rows) && rows.length === 1 && isRecord(rows[0]);
  })();
}

export function createSupabasePlatformAdministratorGrant(config: SupabaseAdapterConfig) {
  return async (input: { userId: string; actorUserId: string; reason: string }): Promise<boolean> => {
    if (!isUuid(input.userId) || !isUuid(input.actorUserId) || input.reason.trim().length < 3 || input.reason.length > 500) return false;
    const params = new URLSearchParams({ on_conflict: "user_id" });
    return platformAdminRequest(config, `/rest/v1/platform_administrators?${params.toString()}`, "POST", {
      user_id: input.userId,
      status: "active",
      granted_by: input.actorUserId,
      granted_at: new Date().toISOString(),
      revoked_by: null,
      revoked_at: null,
      reason: input.reason.trim(),
    });
  };
}

export function createSupabasePlatformAdministratorRevoker(config: SupabaseAdapterConfig) {
  return async (input: { userId: string; actorUserId: string; reason: string }): Promise<boolean> => {
    if (!isUuid(input.userId) || !isUuid(input.actorUserId) || input.reason.trim().length < 3 || input.reason.length > 500) return false;
    const params = new URLSearchParams({ user_id: `eq.${input.userId}`, status: "eq.active" });
    return platformAdminRequest(config, `/rest/v1/platform_administrators?${params.toString()}`, "PATCH", {
      status: "revoked",
      revoked_by: input.actorUserId,
      revoked_at: new Date().toISOString(),
      reason: input.reason.trim(),
    });
  };
}

export function createSupabaseSubscriptionFeatureResolver(config: SupabaseAdapterConfig): (schoolId: string, featureKey: string) => Promise<boolean> {
  if (!config.secretKey) {
    return async () => { throw new Error("Subscription feature checks require a server-only Supabase secret key."); };
  }
  const base = config.url.replace(/\/$/, "");
  const fetcher = config.fetcher ?? fetch;
  return async (schoolId, featureKey) => {
    if (!isUuid(schoolId) || typeof featureKey !== "string" || featureKey.length < 3 || featureKey.length > 120) return false;
    const params = new URLSearchParams({
      select: "status,starts_at,ends_at,trial_ends_at,billing_plans(billing_plan_features(feature_key)),school_subscription_addons(addon_code,status,starts_at,ends_at)",
      school_id: `eq.${schoolId}`,
      status: "in.(active,trialing,past_due,suspended)",
      order: "created_at.desc",
      limit: "1",
    });
    const response = await fetcher(new URL(`/rest/v1/school_subscriptions?${params.toString()}`, base), {
      method: "GET",
      headers: { apikey: config.secretKey!, Authorization: `Bearer ${config.secretKey!}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("Subscription entitlement lookup failed.");
    const rows: unknown = await response.json();
    if (!Array.isArray(rows) || rows.length !== 1 || !isRecord(rows[0])) return false;
    const row = rows[0];
    const plan = Array.isArray(row.billing_plans) ? row.billing_plans[0] : row.billing_plans;
    if (!isRecord(plan) || !Array.isArray(plan.billing_plan_features) || !Array.isArray(row.school_subscription_addons)) return false;
    const planFeatures: string[] = [];
    for (const item of plan.billing_plan_features) {
      if (!isRecord(item) || typeof item.feature_key !== "string") return false;
      planFeatures.push(item.feature_key);
    }
    const addons: Array<{ code: AddonCode; status: "pending" | "active" | "cancelled" | "expired"; startsAt?: string | null; endsAt?: string | null }> = [];
    const validAddonCodes = new Set<AddonCode>(["parent_portal","mobile_money_collection","additional_campus","staff_training","sms_bundle"]);
    for (const item of row.school_subscription_addons) {
      if (!isRecord(item) || typeof item.addon_code !== "string" || !validAddonCodes.has(item.addon_code as AddonCode)
        || !["pending","active","cancelled","expired"].includes(String(item.status))) return false;
      addons.push({
        code: item.addon_code as AddonCode,
        status: item.status as "pending" | "active" | "cancelled" | "expired",
        startsAt: typeof item.starts_at === "string" ? item.starts_at : null,
        endsAt: typeof item.ends_at === "string" ? item.ends_at : null,
      });
    }
    if (typeof row.status !== "string") return false;
    const decision = resolveSubscriptionEntitlements({
      status: row.status as "pending" | "trialing" | "active" | "past_due" | "suspended" | "cancelled" | "expired",
      startsAt: typeof row.starts_at === "string" ? row.starts_at : null,
      endsAt: typeof row.ends_at === "string" ? row.ends_at : null,
      trialEndsAt: typeof row.trial_ends_at === "string" ? row.trial_ends_at : null,
      planFeatures,
      addons,
    }, new Date().toISOString());
    return decision.active && decision.featureKeys.includes(featureKey);
  };
}

/** Membership and school state are resolved from persisted rows, under RLS. */
export function createSupabaseTenantContextResolver(config: SupabaseAdapterConfig): TenantContextResolver {
  const api = createDataApi(config);
  return async ({ authenticatedUserId, requestedSchoolId, accessToken }) => {
    if (!isUuid(authenticatedUserId) || !isUuid(requestedSchoolId)
      || typeof accessToken !== "string" || accessToken.length < 20) return null;

    const membershipParams = new URLSearchParams({
      select: "id,user_id,school_id,role,status",
      user_id: `eq.${authenticatedUserId}`,
      school_id: `eq.${requestedSchoolId}`,
      limit: "2",
    });
    const memberships = await api.request<unknown>(
      `/rest/v1/school_memberships?${membershipParams.toString()}`,
      accessToken,
    );
    if (!Array.isArray(memberships) || memberships.length !== 1 || !isRecord(memberships[0])) return null;
    const membership = memberships[0];
    if (membership.user_id !== authenticatedUserId
      || membership.school_id !== requestedSchoolId
      || membership.status !== "active"
      || typeof membership.id !== "string"
      || typeof membership.role !== "string") return null;

    const schoolParams = new URLSearchParams({
      select: "id,status",
      id: `eq.${requestedSchoolId}`,
      limit: "2",
    });
    const schools = await api.request<unknown>(`/rest/v1/schools?${schoolParams.toString()}`, accessToken);
    if (!Array.isArray(schools) || schools.length !== 1 || !isRecord(schools[0])) return null;
    if (schools[0].id !== requestedSchoolId || schools[0].status !== "active") return null;

    const permissions = await api.request<unknown>("/rest/v1/rpc/get_my_school_permissions", accessToken, {
      method: "POST",
      body: JSON.stringify({ p_school_id: requestedSchoolId }),
    });
    if (!Array.isArray(permissions) || permissions.some(permission => typeof permission !== "string")) return null;

    return {
      userId: authenticatedUserId,
      schoolId: requestedSchoolId,
      membershipId: membership.id,
      role: membership.role === "staff" ? "school_staff" : membership.role,
      permissions: permissions as string[],
    };
  };
}

export function createSupabaseSchoolProfileReader(config: SupabaseAdapterConfig): SchoolProfileReader {
  const api = createDataApi(config);
  return async (context, accessToken) => {
    if (typeof accessToken !== "string" || accessToken.length < 20 || !isUuid(context.schoolId)) return null;
    const params = new URLSearchParams({
      select: "id,name,slug,country_code,timezone,status",
      id: `eq.${context.schoolId}`,
      limit: "2",
    });
    const rows = await api.request<unknown>(`/rest/v1/schools?${params.toString()}`, accessToken);
    if (!Array.isArray(rows) || rows.length !== 1 || !isRecord(rows[0])) return null;
    const row = rows[0];
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      countryCode: row.country_code,
      timezone: row.timezone,
      status: row.status,
    };
  };
}


const SCHOOL_RECORD_TABLES: Record<SchoolRecordResource, { table: string; select: string }> = {
  "academic-years": {
    table: "academic_years",
    select: "id,school_id,name,starts_on,ends_on,status,created_at,updated_at",
  },
  "academic-terms": {
    table: "academic_terms",
    select: "id,school_id,academic_year_id,name,starts_on,ends_on,status,created_at,updated_at",
  },
  classes: {
    table: "school_classes",
    select: "id,school_id,academic_year_id,name,level_code,stream,capacity,status,created_at,updated_at",
  },
  students: {
    table: "students",
    select: "id,school_id,student_id_number,admission_number,first_name,last_name,other_names,date_of_birth,admission_date,status,created_at,updated_at",
  },
  guardians: {
    table: "guardians",
    select: "id,school_id,user_id,full_name,phone,email,created_at,updated_at",
  },
  "student-guardians": {
    table: "student_guardians",
    select: "id,school_id,student_id,guardian_id,relationship,is_primary,can_receive_sms,verified_at,created_at",
  },
  enrolments: {
    table: "class_enrolments",
    select: "id,school_id,student_id,class_id,academic_year_id,start_date,end_date,status,created_at,updated_at",
  },
};

/** Read-only, paginated records; Postgres RLS remains the final tenant boundary. */
export function createSupabaseSchoolRecordsReader(config: SupabaseAdapterConfig): SchoolRecordsReader {
  const api = createDataApi(config);
  return async (context, accessToken, resource, page) => {
    if (typeof accessToken !== "string" || accessToken.length < 20 || !isUuid(context.schoolId)) return null;
    const definition = SCHOOL_RECORD_TABLES[resource];
    if (!definition) return null;
    const params = new URLSearchParams({
      select: definition.select,
      school_id: `eq.${context.schoolId}`,
      order: "created_at.desc",
      limit: String(page.limit),
      offset: String(page.offset),
    });
    const rows = await api.request<unknown>(
      `/rest/v1/${definition.table}?${params.toString()}`,
      accessToken,
    );
    return Array.isArray(rows) ? rows : null;
  };
}


/** Lists only the caller's active memberships and their RLS-visible school profiles. */
export function createSupabaseUserSchoolsReader(config: SupabaseAdapterConfig): UserSchoolsReader {
  const api = createDataApi(config);
  return async (userId, accessToken) => {
    if (!isUuid(userId) || typeof accessToken !== "string" || accessToken.length < 20) return null;
    const params = new URLSearchParams({
      select: "role,school:schools!school_memberships_school_id_fkey(id,name,slug,school_id_number,country_code,timezone,status)",
      user_id: `eq.${userId}`,
      status: "eq.active",
      order: "created_at.asc",
      limit: "1000",
    });
    const rows = await api.request<unknown>(`/rest/v1/school_memberships?${params.toString()}`, accessToken);
    if (!Array.isArray(rows)) return null;
    return rows.flatMap((row) => {
      if (!isRecord(row) || typeof row.role !== "string" || !isRecord(row.school)) return [];
      const school = row.school;
      return [{
        id: school.id,
        name: school.name,
        slug: school.slug,
        schoolIdNumber: school.school_id_number,
        role: row.role === "staff" ? "school_staff" : row.role,
        countryCode: school.country_code,
        timezone: school.timezone,
        status: school.status,
      }];
    });
  };
}


export type ParentAccessCodeIssuer = (input: {
  schoolId: string;
  studentId: string;
  guardianId: string;
  codeHash: string;
  accessToken: string;
}) => Promise<string | null>;

export type ParentAccessCodeRevoker = (input: {
  schoolId: string;
  codeId: string;
  accessToken: string;
}) => Promise<boolean>;

/** Uses the staff member's verified Supabase JWT; database function rechecks school permission and guardian linkage. */
export function createSupabaseParentAccessCodeIssuer(config: SupabaseAdapterConfig): ParentAccessCodeIssuer {
  const api = createDataApi(config);
  return async ({ schoolId, studentId, guardianId, codeHash, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(studentId) || !isUuid(guardianId)
      || !/^[0-9a-f]{64}$/.test(codeHash) || accessToken.length < 20) return null;
    const result = await api.request<unknown>("/rest/v1/rpc/issue_parent_access_code", accessToken, {
      method: "POST",
      body: JSON.stringify({
        p_school_id: schoolId,
        p_student_id: studentId,
        p_guardian_id: guardianId,
        p_code_hash: codeHash,
      }),
    });
    return isUuid(result) ? result : null;
  };
}

export function createSupabaseParentAccessCodeRevoker(config: SupabaseAdapterConfig): ParentAccessCodeRevoker {
  const api = createDataApi(config);
  return async ({ schoolId, codeId, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(codeId) || accessToken.length < 20) return false;
    const result = await api.request<unknown>("/rest/v1/rpc/revoke_parent_access_code", accessToken, {
      method: "POST",
      body: JSON.stringify({ p_school_id: schoolId, p_code_id: codeId }),
    });
    return result === true;
  };
}


export type ParentPinSetter = (input: {
  studentIdNumber: string;
  activationHash: string;
  pinHash: string;
  attemptKey: string;
}) => Promise<boolean>;

/** Completes first-time PIN setup using a one-time school-issued activation code. */
export function createSupabaseParentPinSetter(config: SupabaseAdapterConfig): ParentPinSetter {
  const api = createDataApi(config);
  return async ({ studentIdNumber, activationHash, pinHash, attemptKey }) => {
    if (!config.secretKey || !studentIdNumber.trim() || studentIdNumber.length > 80
      || !/^[0-9a-f]{64}$/.test(activationHash)
      || !/^[0-9a-f]{64}$/.test(pinHash)
      || !/^[0-9a-f]{64}$/.test(attemptKey)) return false;
    const result = await api.request<unknown>("/rest/v1/rpc/set_parent_pin", null, {
      method: "POST",
      apiKey: config.secretKey,
      body: JSON.stringify({
        p_student_id_number: studentIdNumber.trim(),
        p_activation_hash: activationHash,
        p_pin_hash: pinHash,
        p_attempt_key: attemptKey,
      }),
    });
    return result === true;
  };
}

export type ParentAccessVerifier = (input: {
  studentIdNumber: string;
  codeHash: string;
  attemptKey: string;
  sessionHash: string;
}) => Promise<unknown | null>;

export function createSupabaseParentAccessVerifier(config: SupabaseAdapterConfig): ParentAccessVerifier {
  const api = createDataApi(config);
  return async ({ studentIdNumber, codeHash, attemptKey, sessionHash }) => {
    if (!config.secretKey || !studentIdNumber.trim() || studentIdNumber.length > 80
      || !/^[0-9a-f]{64}$/.test(codeHash)
      || !/^[0-9a-f]{64}$/.test(attemptKey)
      || !/^[0-9a-f]{64}$/.test(sessionHash)) return null;
    return await api.request<unknown>("/rest/v1/rpc/verify_parent_access", null, {
      method: "POST",
      apiKey: config.secretKey,
      body: JSON.stringify({
        p_student_id_number: studentIdNumber.trim(),
        p_code_hash: codeHash,
        p_attempt_key: attemptKey,
        p_session_hash: sessionHash,
      }),
    });
  };
}

export type ParentPortalSessionReader = (sessionHash: string) => Promise<unknown | null>;
export function createSupabaseParentPortalSessionReader(config: SupabaseAdapterConfig): ParentPortalSessionReader {
  const api = createDataApi(config);
  return async (sessionHash) => {
    if (!config.secretKey || !/^[0-9a-f]{64}$/.test(sessionHash)) return null;
    return await api.request<unknown>("/rest/v1/rpc/get_parent_portal_session", null, {
      method: "POST",
      apiKey: config.secretKey,
      body: JSON.stringify({ p_session_hash: sessionHash }),
    });
  };
}

export type ParentPortalSessionRevoker = (sessionHash: string) => Promise<boolean>;
export function createSupabaseParentPortalSessionRevoker(config: SupabaseAdapterConfig): ParentPortalSessionRevoker {
  const api = createDataApi(config);
  return async (sessionHash) => {
    if (!config.secretKey || !/^[0-9a-f]{64}$/.test(sessionHash)) return false;
    const result = await api.request<unknown>("/rest/v1/rpc/revoke_parent_portal_session", null, {
      method: "POST",
      apiKey: config.secretKey,
      body: JSON.stringify({ p_session_hash: sessionHash }),
    });
    return result === true;
  };
}


export type FinanceInvoiceLineInput = {
  description: string;
  quantity: number;
  unitAmount: number;
  categoryId?: string;
  feeStructureId?: string;
};
export type FinanceInvoiceDraftCreator = (input: {
  schoolId: string;
  studentId: string;
  academicYearId: string;
  dueDate: string | null;
  notes: string;
  lines: FinanceInvoiceLineInput[];
  accessToken: string;
}) => Promise<unknown | null>;
export type FinanceInvoiceIssuer = (input: { schoolId: string; invoiceId: string; accessToken: string }) => Promise<boolean>;
export type FinancePaymentRecorder = (input: {
  schoolId: string;
  invoiceId: string;
  amount: number;
  paymentMethod: string;
  reference: string;
  payerName: string;
  paidAt: string | null;
  notes: string;
  accessToken: string;
}) => Promise<unknown | null>;
export type FinanceBalanceReader = (input: {
  schoolId: string;
  limit: number;
  offset: number;
  accessToken: string;
}) => Promise<unknown | null>;

/** Finance mutations use authenticated RPCs; the database rechecks permission and tenant relationships. */
export function createSupabaseFinanceInvoiceDraftCreator(config: SupabaseAdapterConfig): FinanceInvoiceDraftCreator {
  const api = createDataApi(config);
  return async ({ schoolId, studentId, academicYearId, dueDate, notes, lines, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(studentId) || !isUuid(academicYearId)
      || accessToken.length < 20 || !Array.isArray(lines) || lines.length < 1 || lines.length > 50) return null;
    return await api.request<unknown>("/rest/v1/rpc/create_fee_invoice_draft", accessToken, {
      method: "POST",
      body: JSON.stringify({
        p_school_id: schoolId,
        p_student_id: studentId,
        p_academic_year_id: academicYearId,
        p_due_date: dueDate,
        p_notes: notes,
        p_lines: lines.map(line => ({
          description: line.description,
          quantity: line.quantity,
          unitAmount: line.unitAmount,
          categoryId: line.categoryId ?? null,
          feeStructureId: line.feeStructureId ?? null,
        })),
      }),
    });
  };
}

export function createSupabaseFinanceInvoiceIssuer(config: SupabaseAdapterConfig): FinanceInvoiceIssuer {
  const api = createDataApi(config);
  return async ({ schoolId, invoiceId, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(invoiceId) || accessToken.length < 20) return false;
    const result = await api.request<unknown>("/rest/v1/rpc/issue_fee_invoice", accessToken, {
      method: "POST",
      body: JSON.stringify({ p_school_id: schoolId, p_invoice_id: invoiceId }),
    });
    return result === true;
  };
}

export function createSupabaseFinancePaymentRecorder(config: SupabaseAdapterConfig): FinancePaymentRecorder {
  const api = createDataApi(config);
  return async ({ schoolId, invoiceId, amount, paymentMethod, reference, payerName, paidAt, notes, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(invoiceId) || accessToken.length < 20
      || !Number.isFinite(amount) || amount <= 0) return null;
    return await api.request<unknown>("/rest/v1/rpc/record_fee_payment", accessToken, {
      method: "POST",
      body: JSON.stringify({
        p_school_id: schoolId,
        p_invoice_id: invoiceId,
        p_amount: amount,
        p_payment_method: paymentMethod,
        p_reference: reference,
        p_payer_name: payerName,
        p_paid_at: paidAt,
        p_notes: notes,
      }),
    });
  };
}

export function createSupabaseFinanceBalanceReader(config: SupabaseAdapterConfig): FinanceBalanceReader {
  const api = createDataApi(config);
  return async ({ schoolId, limit, offset, accessToken }) => {
    if (!isUuid(schoolId) || accessToken.length < 20) return null;
    const params = new URLSearchParams({
      select: "school_id,invoice_id,invoice_number,student_id,academic_year_id,issue_date,due_date,status,currency_code,subtotal,adjustment_total,invoice_total,paid_total,outstanding_balance",
      school_id: `eq.${schoolId}`,
      status: "eq.issued",
      order: "issue_date.desc,invoice_number.desc",
      limit: String(limit),
      offset: String(offset),
    });
    const rows = await api.request<unknown>(`/rest/v1/student_invoice_balances?${params.toString()}`, accessToken);
    return Array.isArray(rows) ? rows : null;
  };
}


export type FinanceCatalogReader = (input: { schoolId: string; accessToken: string }) => Promise<{
  categories: unknown[];
  structures: unknown[];
} | null>;
export type FinanceCategoryCreator = (input: {
  schoolId: string; code: string; name: string; description: string; accessToken: string;
}) => Promise<unknown | null>;
export type FinanceStructureCreator = (input: {
  schoolId: string; academicYearId: string; classId: string | null; categoryId: string;
  name: string; amount: number; dueDate: string | null; isMandatory: boolean; accessToken: string;
}) => Promise<unknown | null>;

export function createSupabaseFinanceCatalogReader(config: SupabaseAdapterConfig): FinanceCatalogReader {
  const api = createDataApi(config);
  return async ({ schoolId, accessToken }) => {
    if (!isUuid(schoolId) || accessToken.length < 20) return null;
    const categoriesQuery = new URLSearchParams({
      select: "id,code,name,description,is_active",
      school_id: `eq.${schoolId}`,
      order: "name.asc",
    });
    const structuresQuery = new URLSearchParams({
      select: "id,academic_year_id,class_id,category_id,name,amount,currency_code,due_date,is_mandatory,status",
      school_id: `eq.${schoolId}`,
      order: "name.asc",
    });
    const [categories, structures] = await Promise.all([
      api.request<unknown>(`/rest/v1/fee_categories?${categoriesQuery.toString()}`, accessToken),
      api.request<unknown>(`/rest/v1/fee_structures?${structuresQuery.toString()}`, accessToken),
    ]);
    return Array.isArray(categories) && Array.isArray(structures) ? { categories, structures } : null;
  };
}

export function createSupabaseFinanceCategoryCreator(config: SupabaseAdapterConfig): FinanceCategoryCreator {
  const api = createDataApi(config);
  return async ({ schoolId, code, name, description, accessToken }) => {
    if (!isUuid(schoolId) || accessToken.length < 20) return null;
    return await api.request<unknown>("/rest/v1/rpc/create_fee_category", accessToken, {
      method: "POST",
      body: JSON.stringify({ p_school_id: schoolId, p_code: code, p_name: name, p_description: description }),
    });
  };
}

export function createSupabaseFinanceStructureCreator(config: SupabaseAdapterConfig): FinanceStructureCreator {
  const api = createDataApi(config);
  return async ({ schoolId, academicYearId, classId, categoryId, name, amount, dueDate, isMandatory, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(academicYearId) || !isUuid(categoryId)
      || (classId !== null && !isUuid(classId)) || accessToken.length < 20
      || !Number.isFinite(amount) || amount <= 0) return null;
    return await api.request<unknown>("/rest/v1/rpc/create_fee_structure", accessToken, {
      method: "POST",
      body: JSON.stringify({
        p_school_id: schoolId,
        p_academic_year_id: academicYearId,
        p_class_id: classId,
        p_category_id: categoryId,
        p_name: name,
        p_amount: amount,
        p_due_date: dueDate,
        p_is_mandatory: isMandatory,
      }),
    });
  };
}


export type FinanceAdjustment = {
  id: string; invoice_id: string; adjustment_type: string; amount: number;
  reason: string; status: string; created_at: string; review_note: string;
};
export type FinanceAdjustmentReader = (input: { schoolId: string; limit: number; offset: number; accessToken: string }) => Promise<unknown[] | null>;
export type FinanceAdjustmentCreator = (input: {
  schoolId: string; invoiceId: string; adjustmentType: string; amount: number; reason: string; accessToken: string;
}) => Promise<unknown | null>;
export type FinanceAdjustmentReviewer = (input: {
  schoolId: string; adjustmentId: string; decision: "approved" | "rejected"; reviewNote: string; accessToken: string;
}) => Promise<boolean>;

export function createSupabaseFinanceAdjustmentReader(config: SupabaseAdapterConfig): FinanceAdjustmentReader {
  const api = createDataApi(config);
  return async ({ schoolId, limit, offset, accessToken }) => {
    if (!isUuid(schoolId) || accessToken.length < 20) return null;
    const params = new URLSearchParams({
      select: "id,invoice_id,adjustment_type,amount,reason,status,created_at,review_note",
      school_id: `eq.${schoolId}`,
      order: "created_at.desc",
      limit: String(limit),
      offset: String(offset),
    });
    const rows = await api.request<unknown>(`/rest/v1/student_fee_adjustments?${params.toString()}`, accessToken);
    return Array.isArray(rows) ? rows : null;
  };
}

export function createSupabaseFinanceAdjustmentCreator(config: SupabaseAdapterConfig): FinanceAdjustmentCreator {
  const api = createDataApi(config);
  return async ({ schoolId, invoiceId, adjustmentType, amount, reason, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(invoiceId) || accessToken.length < 20
      || !Number.isFinite(amount) || amount <= 0) return null;
    return await api.request<unknown>("/rest/v1/rpc/create_fee_adjustment", accessToken, {
      method: "POST",
      body: JSON.stringify({
        p_school_id: schoolId, p_invoice_id: invoiceId,
        p_adjustment_type: adjustmentType, p_amount: amount, p_reason: reason,
      }),
    });
  };
}

export function createSupabaseFinanceAdjustmentReviewer(config: SupabaseAdapterConfig): FinanceAdjustmentReviewer {
  const api = createDataApi(config);
  return async ({ schoolId, adjustmentId, decision, reviewNote, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(adjustmentId) || accessToken.length < 20) return false;
    const result = await api.request<unknown>("/rest/v1/rpc/review_fee_adjustment", accessToken, {
      method: "POST",
      body: JSON.stringify({
        p_school_id: schoolId, p_adjustment_id: adjustmentId,
        p_decision: decision, p_review_note: reviewNote,
      }),
    });
    return result === true;
  };
}


export type PlatformBillingHistoryReader = (input: { schoolId: string; subscriptionId?: string; limit: number; offset: number }) => Promise<unknown[]>;
export type PlatformBillingExpiryProcessor = () => Promise<number>;

export function createSupabasePlatformBillingHistoryReader(config: SupabaseAdapterConfig): PlatformBillingHistoryReader {
  if (!config.secretKey) throw new Error("Platform billing history requires a server-only Supabase secret key.");
  const fetcher = config.fetcher ?? fetch;
  return async ({ schoolId, subscriptionId, limit, offset }) => {
    const params = new URLSearchParams({
      select: "id,school_id,subscription_id,actor_user_id,event_type,metadata,created_at",
      school_id: `eq.${schoolId}`,
      order: "created_at.desc",
      limit: String(limit),
      offset: String(offset),
    });
    if (subscriptionId) params.set("subscription_id", `eq.${subscriptionId}`);
    const response = await fetcher(new URL(`/rest/v1/school_subscription_events?${params.toString()}`, config.url), {
      method: "GET",
      headers: { apikey: config.secretKey!, Authorization: `Bearer ${config.secretKey!}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("Platform billing history could not be loaded.");
    const rows: unknown = await response.json();
    return Array.isArray(rows) ? rows : [];
  };
}

export function createSupabasePlatformBillingExpiryProcessor(config: SupabaseAdapterConfig): PlatformBillingExpiryProcessor {
  if (!config.secretKey) throw new Error("Subscription expiry processing requires a server-only Supabase secret key.");
  const fetcher = config.fetcher ?? fetch;
  return async () => {
    const response = await fetcher(new URL("/rest/v1/rpc/platform_expire_due_school_subscriptions", config.url), {
      method: "POST",
      headers: { apikey: config.secretKey!, Authorization: `Bearer ${config.secretKey!}`, Accept: "application/json", "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error("Subscription expiry processing failed.");
    const result: unknown = await response.json();
    if (typeof result !== "number" || !Number.isInteger(result) || result < 0) throw new Error("Subscription expiry processor returned an invalid count.");
    return result;
  };
}

export type PlatformBillingSubscriptionReader = (input: { limit: number; offset: number }) => Promise<unknown[]>;
export type PlatformBillingSubscriptionAssigner = (input: {
  schoolId: string; planCode: string; billingPeriod: "term" | "annual";
  status: "pending" | "active" | "trialing"; startsAt: string; endsAt: string | null;
  trialEndsAt: string | null; implementationFee: number; waiveImplementationFee: boolean;
  waiverReason: string; reason: string; actorUserId: string;
}) => Promise<string | null>;
export type PlatformBillingAddonAssigner = (input: {
  subscriptionId: string; addonCode: string; quantity: number; status: "pending" | "active";
  startsAt: string; endsAt: string | null; providerCost: number | null;
  reason: string; actorUserId: string;
}) => Promise<string | null>;

function createPlatformBillingRpc(config: SupabaseAdapterConfig, functionName: string) {
  if (!config.secretKey) throw new Error("Platform billing requires a server-only Supabase secret key.");
  const fetcher = config.fetcher ?? fetch;
  return async (body: Record<string, unknown>): Promise<string | null> => {
    const response = await fetcher(new URL(`/rest/v1/rpc/${functionName}`, config.url), {
      method: "POST",
      headers: {
        apikey: config.secretKey!,
        Authorization: `Bearer ${config.secretKey!}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("Platform billing operation failed.");
    const result: unknown = await response.json();
    return isUuid(result) ? result : null;
  };
}

export function createSupabasePlatformBillingSubscriptionReader(config: SupabaseAdapterConfig): PlatformBillingSubscriptionReader {
  if (!config.secretKey) throw new Error("Platform billing reads require a server-only Supabase secret key.");
  const fetcher = config.fetcher ?? fetch;
  return async ({ limit, offset }) => {
    const params = new URLSearchParams({
      select: "id,school_id,plan_code,plan_version,student_band_code,student_count_snapshot,base_amount,billing_period,subtotal_amount,discount_amount,total_amount,implementation_fee,implementation_fee_due,status,starts_at,ends_at,trial_ends_at,created_at,schools(name),school_subscription_addons(id,addon_code,quantity,unit_amount,provider_cost,markup_percent,billing_period,total_amount,status,starts_at,ends_at)",
      order: "created_at.desc",
      limit: String(limit),
      offset: String(offset),
    });
    const response = await fetcher(new URL(`/rest/v1/school_subscriptions?${params.toString()}`, config.url), {
      method: "GET",
      headers: { apikey: config.secretKey!, Authorization: `Bearer ${config.secretKey!}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("Platform billing subscriptions could not be loaded.");
    const rows: unknown = await response.json();
    return Array.isArray(rows) ? rows : [];
  };
}

export function createSupabasePlatformBillingSubscriptionAssigner(config: SupabaseAdapterConfig): PlatformBillingSubscriptionAssigner {
  const rpc = createPlatformBillingRpc(config, "platform_assign_school_subscription");
  return async (input) => {
    if (!isUuid(input.schoolId) || !isUuid(input.actorUserId)) return null;
    return rpc({
      p_school_id: input.schoolId, p_plan_code: input.planCode, p_billing_period: input.billingPeriod,
      p_status: input.status, p_starts_at: input.startsAt, p_ends_at: input.endsAt,
      p_trial_ends_at: input.trialEndsAt, p_implementation_fee: input.implementationFee,
      p_waive_implementation_fee: input.waiveImplementationFee, p_waiver_reason: input.waiverReason,
      p_reason: input.reason, p_actor_user_id: input.actorUserId,
    });
  };
}

export function createSupabasePlatformBillingAddonAssigner(config: SupabaseAdapterConfig): PlatformBillingAddonAssigner {
  const rpc = createPlatformBillingRpc(config, "platform_set_subscription_addon");
  return async (input) => {
    if (!isUuid(input.subscriptionId) || !isUuid(input.actorUserId)) return null;
    return rpc({
      p_subscription_id: input.subscriptionId, p_addon_code: input.addonCode,
      p_quantity: input.quantity, p_status: input.status, p_starts_at: input.startsAt,
      p_ends_at: input.endsAt, p_provider_cost: input.providerCost,
      p_reason: input.reason, p_actor_user_id: input.actorUserId,
    });
  };
}


export type PlatformBillingSubscriptionLifecycleAction = (input: {
  subscriptionId: string; action: "suspend" | "resume" | "cancel" | "renew";
  reason: string; actorUserId: string;
}) => Promise<string | null>;

export function createSupabasePlatformBillingSubscriptionLifecycleAction(config: SupabaseAdapterConfig): PlatformBillingSubscriptionLifecycleAction {
  const rpc = createPlatformBillingRpc(config, "platform_transition_school_subscription");
  return async (input) => {
    if (!isUuid(input.subscriptionId) || !isUuid(input.actorUserId)
      || !["suspend","resume","cancel","renew"].includes(input.action)
      || input.reason.trim().length < 3 || input.reason.length > 500) return null;
    return rpc({
      p_subscription_id: input.subscriptionId,
      p_action: input.action,
      p_reason: input.reason.trim(),
      p_actor_user_id: input.actorUserId,
    });
  };
}

export type PlatformBillingSchoolReader = () => Promise<unknown[]>;
export function createSupabasePlatformBillingSchoolReader(config: SupabaseAdapterConfig): PlatformBillingSchoolReader {
  if (!config.secretKey) throw new Error("Platform billing school reads require a server-only Supabase secret key.");
  const fetcher = config.fetcher ?? fetch;
  return async () => {
    const params = new URLSearchParams({
      select: "id,name,status,students(count)",
      status: "eq.active",
      order: "name.asc",
      limit: "200",
    });
    const response = await fetcher(new URL(`/rest/v1/schools?${params.toString()}`, config.url), {
      method: "GET",
      headers: { apikey: config.secretKey!, Authorization: `Bearer ${config.secretKey!}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("Platform billing school list could not be loaded.");
    const rows: unknown = await response.json();
    return Array.isArray(rows) ? rows : [];
  };
}


export type PlatformAdministratorDirectoryReader = (search?: string) => Promise<{ users: unknown[]; events: unknown[] }>;
export function createSupabasePlatformAdministratorDirectoryReader(config: SupabaseAdapterConfig): PlatformAdministratorDirectoryReader {
  if (!config.secretKey) throw new Error("Platform administrator directory requires a server-only Supabase secret key.");
  const fetcher = config.fetcher ?? fetch;
  return async (search = "") => {
    const base = config.url.replace(/\/$/, "");
    const headers = { apikey: config.secretKey!, Authorization: `Bearer ${config.secretKey!}`, Accept: "application/json" };
    const [appUsersResponse, adminsResponse, eventsResponse] = await Promise.all([
      fetcher(new URL("/rest/v1/users?select=id,email,full_name,status&status=eq.active&order=id.asc&limit=1000", base), { headers, signal: AbortSignal.timeout(8000) }),
      fetcher(new URL("/rest/v1/platform_administrators?select=user_id,status,granted_by,granted_at,revoked_by,revoked_at,reason&order=granted_at.desc&limit=500", base), { headers, signal: AbortSignal.timeout(8000) }),
      fetcher(new URL("/rest/v1/platform_administrator_events?select=id,subject_user_id,actor_user_id,event_type,reason,created_at&order=created_at.desc&limit=100", base), { headers, signal: AbortSignal.timeout(8000) }),
    ]);
    if (!appUsersResponse.ok || !adminsResponse.ok || !eventsResponse.ok) {
      throw new Error("Platform administrator directory could not be loaded.");
    }
    const [appUsers, admins, events]: [unknown, unknown, unknown] = await Promise.all([
      appUsersResponse.json(), adminsResponse.json(), eventsResponse.json(),
    ]);
    if (!Array.isArray(appUsers) || !Array.isArray(admins) || !Array.isArray(events)) {
      throw new Error("Platform administrator directory returned an invalid response.");
    }
    const adminByUser = new Map<string, Record<string, unknown>>();
    for (const admin of admins) if (isRecord(admin) && typeof admin.user_id === "string") adminByUser.set(admin.user_id, admin);
    const needle = search.trim().toLowerCase();
    const users = appUsers.flatMap((appUser) => {
      if (!isRecord(appUser) || typeof appUser.id !== "string") return [];
      const email = typeof appUser.email === "string" ? appUser.email : "";
      const displayName = typeof appUser.full_name === "string" ? appUser.full_name : "";
      const admin = adminByUser.get(appUser.id);
      const row = { userId: appUser.id, email, displayName, accountStatus: appUser.status, platformStatus: admin?.status ?? "not_assigned", grantedAt: admin?.granted_at ?? null, reason: admin?.reason ?? null };
      return !needle || email.toLowerCase().includes(needle) || displayName.toLowerCase().includes(needle) || appUser.id.toLowerCase() === needle ? [row] : [];
    });
    return { users, events };
  };
}
