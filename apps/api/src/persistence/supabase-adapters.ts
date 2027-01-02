import type { FastifyRequest } from "fastify";
import type { AuthenticationAdapter } from "../domain/authentication.js";
import type { TenantContextResolver } from "../domain/tenant-authorization.js";
import type { SchoolProfileReader } from "../domain/school-profile.js";
import type { SchoolRecordResource, SchoolRecordsReader } from "../domain/school-records.js";
import type { UserSchoolsReader } from "../domain/user-schools.js";
import type { FounderSchoolProvisioner } from "../domain/founder-school-provisioning.js";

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
      let payload: unknown = null;
      try { payload = await response.clone().json(); } catch { /* Error bodies are optional and may not be JSON. */ }
      const errorPayload = isRecord(payload) ? payload : {};
      const code = typeof errorPayload.code === "string" && /^[A-Z0-9]{2,10}$/.test(errorPayload.code)
        ? errorPayload.code : undefined;
      const message = typeof errorPayload.message === "string" ? errorPayload.message.slice(0, 300) : undefined;
      if (response.status === 401 || response.status === 403) {
        throw Object.assign(new Error("Supabase request was not authorized."), {
          statusCode: response.status, ...(code ? { supabaseCode: code } : {}),
        });
      }
      throw Object.assign(new Error("Supabase data request failed."), {
        statusCode: response.status, ...(code ? { supabaseCode: code } : {}),
        ...(message ? { supabaseMessage: message } : {}),
      });
    }
    return await response.json() as T;
  }

  async function requestAll<T>(path: string, accessToken: string, pageSize = 500): Promise<T[]> {
    const rows: T[] = [];
    let offset = 0;
    let total: number | null = null;
    while (total === null || offset < total) {
      const url = new URL(path, base);
      url.searchParams.set("limit", String(pageSize));
      const response = await fetcher(url, {
        method: "GET",
        headers: {
          apikey: config.publishableKey,
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
          Prefer: "count=exact",
          "Range-Unit": "items",
          Range: `${offset}-${offset + pageSize - 1}`,
        },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw Object.assign(new Error("Supabase request was not authorized."), { statusCode: response.status });
        }
        throw new Error("Supabase paged data request failed.");
      }
      const contentRange = response.headers.get("content-range");
      const match = contentRange?.match(/^(?:\d+-\d+|\*)\/(\d+)$/);
      if (!match) throw new Error("Supabase did not return an exact count for a paged finance query.");
      const pageTotal = Number(match[1]);
      if (!Number.isSafeInteger(pageTotal) || (total !== null && total !== pageTotal)) {
        throw new Error("Supabase returned an inconsistent count for a paged finance query.");
      }
      total = pageTotal;
      const page: unknown = await response.json();
      if (!Array.isArray(page)) throw new Error("Supabase returned an invalid paged finance response.");
      if (page.length === 0 && offset < total) throw new Error("Supabase returned an incomplete finance page.");
      rows.push(...page as T[]);
      offset += page.length;
      if (offset < total && page.length < pageSize) throw new Error("Supabase returned a truncated finance page.");
    }
    return rows;
  }

  return { request, requestAll };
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

    return { userId, authUserId: authUser.id, userStatus: "active", accessToken };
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

export type ParentFeeCheckoutIntentCreator = (input: { sessionHash: string; amount: number; txRef: string; idempotencyKey: string }) => Promise<unknown>;
export function createSupabaseParentFeeCheckoutIntentCreator(config: SupabaseAdapterConfig): ParentFeeCheckoutIntentCreator {
  const api = createDataApi(config);
  return async (input) => {
    if (!config.secretKey || !/^[0-9a-f]{64}$/.test(input.sessionHash)
      || !Number.isSafeInteger(input.amount) || input.amount <= 0
      || !/^fee_[A-Za-z0-9_-]{12,100}$/.test(input.txRef)
      || input.idempotencyKey.length < 8 || input.idempotencyKey.length > 120) {
      throw new Error("Parent fee checkout input is invalid.");
    }
    return await api.request<unknown>("/rest/v1/rpc/create_parent_school_fee_paychangu_checkout_intent", null, {
      method: "POST",
      apiKey: config.secretKey,
      body: JSON.stringify({
        p_session_hash: input.sessionHash,
        p_amount: input.amount,
        p_tx_ref: input.txRef,
        p_idempotency_key: input.idempotencyKey,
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
export type FinancePaymentReader = (input: {
  schoolId: string; limit: number; offset: number; accessToken: string; studentId?: string;
}) => Promise<unknown[] | null>;
export type FinanceReceiptReader = (input: {
  schoolId: string; paymentId: string; accessToken: string;
}) => Promise<unknown | null>;
export type FinancePaymentReverser = (input: {
  schoolId: string; paymentId: string; reason: string; accessToken: string;
}) => Promise<unknown | null>;



export function createSupabaseFinanceReceiptReader(config: SupabaseAdapterConfig): FinanceReceiptReader {
  const api = createDataApi(config);
  return async ({ schoolId, paymentId, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(paymentId) || accessToken.length < 20) return null;
    return await api.request<unknown>("/rest/v1/rpc/get_fee_payment_receipt", accessToken, {
      method: "POST",
      body: JSON.stringify({ p_school_id: schoolId, p_payment_id: paymentId }),
    });
  };
}

export function createSupabaseFinancePaymentReverser(config: SupabaseAdapterConfig): FinancePaymentReverser {
  const api = createDataApi(config);
  return async ({ schoolId, paymentId, reason, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(paymentId) || accessToken.length < 20
      || reason.trim().length < 3 || reason.trim().length > 500) return null;
    return await api.request<unknown>("/rest/v1/rpc/reverse_fee_payment", accessToken, {
      method: "POST",
      body: JSON.stringify({ p_school_id: schoolId, p_payment_id: paymentId, p_reason: reason.trim() }),
    });
  };
}

export function createSupabaseFinancePaymentReader(config: SupabaseAdapterConfig): FinancePaymentReader {
  const api = createDataApi(config);
  return async ({ schoolId, limit, offset, accessToken, studentId }) => {
    if (!isUuid(schoolId) || (studentId !== undefined && !isUuid(studentId)) || accessToken.length < 20) return null;
    const base = {
      select: "id,receipt_number,amount,currency_code,payment_method,status,payer_name,reference,notes,paid_at,created_at,reversal_reason,reversed_at",
      school_id: `eq.${schoolId}`,
      order: "paid_at.desc,created_at.desc",
    };
    if (!studentId) {
      const params = new URLSearchParams({ ...base, limit: String(limit), offset: String(offset) });
      const rows = await api.request<unknown>(`/rest/v1/fee_payments?${params.toString()}`, accessToken);
      return Array.isArray(rows) ? rows : null;
    }
    // Account receipts and legacy invoice allocations coexist during migration.
    const legacyParams = new URLSearchParams({
      ...base,
      select: base.select + ",fee_payment_allocations!fee_payment_allocations_school_payment_fk!inner(student_invoices!fee_payment_allocations_school_invoice_fk!inner(student_id))",
      "fee_payment_allocations.student_invoices.student_id": `eq.${studentId}`,
      limit: String(limit + offset),
      offset: "0",
    });
    const accountParams = new URLSearchParams({
      ...base,
      account_student_id: `eq.${studentId}`,
      limit: String(limit + offset),
      offset: "0",
    });
    const [legacyRows, accountRows] = await Promise.all([
      api.request<unknown>(`/rest/v1/fee_payments?${legacyParams.toString()}`, accessToken),
      api.request<unknown>(`/rest/v1/fee_payments?${accountParams.toString()}`, accessToken),
    ]);
    if (!Array.isArray(legacyRows) || !Array.isArray(accountRows)) return null;
    const unique = new Map<string, Record<string, unknown>>();
    for (const row of [...legacyRows, ...accountRows]) {
      if (isRecord(row) && typeof row.id === "string") unique.set(row.id, row);
    }
    return [...unique.values()]
      .sort((a, b) => String(b.paid_at ?? "").localeCompare(String(a.paid_at ?? ""))
        || String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))
      .slice(offset, offset + limit);
  };
}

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


export type FinanceAccountBalanceReader = (input: {
  schoolId: string; limit: number; offset: number; accessToken: string; studentId?: string;
}) => Promise<unknown[] | null>;
export type FinanceAccountPaymentRecorder = (input: {
  schoolId: string; studentId: string; academicYearId: string; amount: number;
  paymentMethod: string; reference: string; payerName: string; paidAt: string | null;
  notes: string; accessToken: string;
}) => Promise<unknown | null>;

export function createSupabaseFinanceAccountBalanceReader(config: SupabaseAdapterConfig): FinanceAccountBalanceReader {
  const api = createDataApi(config);
  return async ({ schoolId, limit, offset, accessToken, studentId }) => {
    if (!isUuid(schoolId) || (studentId !== undefined && !isUuid(studentId)) || accessToken.length < 20) return null;
    const params = new URLSearchParams({
      select: "school_id,student_id,academic_year_id,currency_code,due_date,charged_total,paid_total,outstanding_balance",
      school_id: `eq.${schoolId}`,
      order: "academic_year_id.asc,student_id.asc",
      limit: String(limit),
      offset: String(offset),
    });
    if (studentId) params.set("student_id", `eq.${studentId}`);
    const rows = await api.request<unknown>(`/rest/v1/student_fee_account_balances?${params.toString()}`, accessToken);
    return Array.isArray(rows) ? rows : null;
  };
}

export function createSupabaseFinanceAccountPaymentRecorder(config: SupabaseAdapterConfig): FinanceAccountPaymentRecorder {
  const api = createDataApi(config);
  return async ({ schoolId, studentId, academicYearId, amount, paymentMethod, reference, payerName, paidAt, notes, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(studentId) || !isUuid(academicYearId)
      || accessToken.length < 20 || !Number.isFinite(amount) || amount <= 0) return null;
    return await api.request<unknown>("/rest/v1/rpc/record_fee_account_payment", accessToken, {
      method: "POST",
      body: JSON.stringify({
        p_school_id: schoolId, p_student_id: studentId, p_academic_year_id: academicYearId,
        p_amount: amount, p_payment_method: paymentMethod, p_reference: reference,
        p_payer_name: payerName, p_paid_at: paidAt, p_notes: notes,
      }),
    });
  };
}

export type FinanceAccountingReader = (input: { schoolId: string; accessToken: string }) => Promise<{
  accounts: unknown[]; periods: unknown[]; journals: unknown[]; trialBalance: unknown[];
} | null>;
export type FinancePeriodCreator = (input: {
  schoolId: string; name: string; periodStart: string; periodEnd: string; accessToken: string;
}) => Promise<unknown | null>;
export type FinancePeriodCloser = (input: { schoolId: string; periodId: string; reportsReviewed: boolean; exceptionsReviewed: boolean; accessToken: string }) => Promise<boolean>;
export type FinancePeriodCloseReadinessReader = (input: { schoolId: string; periodId: string; accessToken: string }) => Promise<unknown | null>;
export function createSupabaseFinancePeriodCloseReadinessReader(config: SupabaseAdapterConfig): FinancePeriodCloseReadinessReader {
  const api = createDataApi(config);
  return async ({ schoolId, periodId, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(periodId) || accessToken.length < 20) return null;
    return api.request<unknown>("/rest/v1/rpc/get_school_financial_period_close_readiness", accessToken, {
      method: "POST", body: JSON.stringify({ p_school_id: schoolId, p_financial_period_id: periodId }),
    });
  };
}

export function createSupabaseFinancePeriodCloser(config: SupabaseAdapterConfig): FinancePeriodCloser {
  const api = createDataApi(config);
  return async ({ schoolId, periodId, reportsReviewed, exceptionsReviewed, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(periodId) || accessToken.length < 20
      || reportsReviewed !== true || exceptionsReviewed !== true) return false;
    return await api.request<boolean>("/rest/v1/rpc/close_school_financial_period", accessToken, {
      method: "POST", body: JSON.stringify({
        p_school_id: schoolId, p_financial_period_id: periodId,
        p_reports_reviewed: reportsReviewed, p_exceptions_reviewed: exceptionsReviewed,
      }),
    });
  };
}

export type FinanceJournalPoster = (input: {
  schoolId: string; periodId: string; entryDate: string; description: string; sourceType: string;
  sourceId: string | null; idempotencyKey: string;
  lines: { accountId: string; description: string; debit: number; credit: number; costCentreId?: string }[];
  accessToken: string;
}) => Promise<unknown | null>;

export function createSupabaseFinanceAccountingReader(config: SupabaseAdapterConfig): FinanceAccountingReader {
  const api = createDataApi(config);
  return async ({ schoolId, accessToken }) => {
    if (!isUuid(schoolId) || accessToken.length < 20) return null;
    const scoped = new URLSearchParams({ school_id: `eq.${schoolId}` });
    const [accounts, periods, journals, trialBalance] = await Promise.all([
      api.request<unknown>(`/rest/v1/school_chart_of_accounts?select=id,school_id,parent_account_id,account_code,account_name,account_type,normal_balance,system_key,allow_posting,is_active&${scoped.toString()}&order=account_code.asc,id.asc`, accessToken),
      api.request<unknown>(`/rest/v1/school_financial_periods?select=id,school_id,name,period_start,period_end,status,created_at,closed_by,closed_at&${scoped.toString()}&order=period_start.desc,id.asc`, accessToken),
      api.request<unknown>(`/rest/v1/school_finance_journal_entries?select=id,school_id,financial_period_id,entry_number,entry_date,description,source_type,status,total_debit,total_credit,posted_at&${scoped.toString()}&order=entry_date.desc,entry_number.desc&limit=100`, accessToken),
      api.request<unknown>(`/rest/v1/school_finance_trial_balance?select=school_id,account_id,account_code,account_name,account_type,normal_balance,debit_total,credit_total,net_debit_balance,net_credit_balance&${scoped.toString()}&order=account_code.asc`, accessToken),
    ]);
    if (![accounts, periods, journals, trialBalance].every(Array.isArray)) return null;
    return { accounts: accounts as unknown[], periods: periods as unknown[], journals: journals as unknown[], trialBalance: trialBalance as unknown[] };
  };
}

export function createSupabaseFinancePeriodCreator(config: SupabaseAdapterConfig): FinancePeriodCreator {
  const api = createDataApi(config);
  return async ({ schoolId, name, periodStart, periodEnd, accessToken }) => {
    if (!isUuid(schoolId) || accessToken.length < 20) return null;
    return await api.request<unknown>("/rest/v1/rpc/create_school_financial_period", accessToken, {
      method: "POST", body: JSON.stringify({
        p_school_id: schoolId, p_name: name, p_period_start: periodStart, p_period_end: periodEnd,
      }),
    });
  };
}

export function createSupabaseFinanceJournalPoster(config: SupabaseAdapterConfig): FinanceJournalPoster {
  const api = createDataApi(config);
  return async ({ schoolId, periodId, entryDate, description, sourceType, sourceId, idempotencyKey, lines, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(periodId) || (sourceId !== null && !isUuid(sourceId))
      || accessToken.length < 20 || !Array.isArray(lines) || lines.length < 2 || lines.length > 100) return null;
    return await api.request<unknown>("/rest/v1/rpc/post_school_finance_journal", accessToken, {
      method: "POST", body: JSON.stringify({
        p_school_id: schoolId, p_financial_period_id: periodId, p_entry_date: entryDate,
        p_description: description, p_source_type: sourceType, p_source_id: sourceId,
        p_idempotency_key: idempotencyKey,
        p_lines: lines.map(line => ({
          accountId: line.accountId, description: line.description,
          debit: line.debit.toFixed(2), credit: line.credit.toFixed(2), ...(line.costCentreId ? { costCentreId: line.costCentreId } : {}),
        })),
      }),
    });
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


export type FinancePackageCreator = (input: {
  schoolId: string; academicYearId: string; classId: string | null; name: string;
  dueDate: string | null; items: { categoryId: string; name: string; amount: number; isMandatory?: boolean }[];
  accessToken: string;
}) => Promise<unknown | null>;

export function createSupabaseFinancePackageCreator(config: SupabaseAdapterConfig): FinancePackageCreator {
  const api = createDataApi(config);
  return async ({ schoolId, academicYearId, classId, name, dueDate, items, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(academicYearId) || (classId !== null && !isUuid(classId))
      || accessToken.length < 20 || !Array.isArray(items) || items.length < 1 || items.length > 50
      || items.some(item => !isUuid(item.categoryId) || !item.name.trim()
        || !Number.isFinite(item.amount) || item.amount <= 0)) return null;
    return await api.request<unknown>("/rest/v1/rpc/create_class_fee_package", accessToken, {
      method: "POST",
      body: JSON.stringify({
        p_school_id: schoolId, p_academic_year_id: academicYearId, p_academic_term_id: null,
        p_class_id: classId, p_name: name, p_due_date: dueDate,
        p_items: items.map(item => ({
          categoryId: item.categoryId, name: item.name, amount: item.amount,
          isMandatory: item.isMandatory !== false,
        })),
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


/**
 * Founder provisioning uses a server-only Supabase key. The database RPC
 * independently checks the authenticated Founder UUID against its private allowlist.
 */
export function createFounderSchoolProvisioner(config: SupabaseAdapterConfig): FounderSchoolProvisioner {
  if (!config.secretKey) throw new Error("SUPABASE_SECRET_KEY is required for Founder provisioning.");
  const base = config.url;
  const fetcher = config.fetcher ?? fetch;
  return async (input) => {
    const response = await fetcher(new URL("/rest/v1/rpc/complete_school_onboarding_as_founder", base), {
      method: "POST",
      headers: {
        apikey: config.secretKey!,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_actor_auth_user_id: input.actorAuthUserId,
        p_request_id: input.requestId,
        p_school_name: input.schoolName,
        p_school_type: input.schoolType,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw Object.assign(new Error("Founder authorization was denied."), { statusCode: response.status });
      }
      throw new Error("Founder school creation failed.");
    }
    return await response.json() as unknown;
  };
}


/** School subscription reads run as the authenticated school member through RLS identity. */
export function createSchoolPlatformSubscriptionReader(config: SupabaseAdapterConfig) {
  const api = createDataApi(config);
  return async (input: { schoolId: string; accessToken: string }): Promise<unknown> => {
    if (!isUuid(input.schoolId) || input.accessToken.length < 20) {
      throw Object.assign(new Error("A valid authenticated school context is required."), { statusCode: 403 });
    }
    return await api.request<unknown>("/rest/v1/rpc/get_my_school_platform_subscription", input.accessToken, {
      method: "POST",
      body: JSON.stringify({ p_school_id: input.schoolId }),
    });
  };
}

/** Platform administration RPCs use a server-only key; database Founder checks remain authoritative. */
function createPlatformAdminRpc(config: SupabaseAdapterConfig, rpcName: string) {
  if (!config.secretKey) throw new Error("SUPABASE_SECRET_KEY is required for platform billing administration.");
  const fetcher = config.fetcher ?? fetch;
  return async (actorAuthUserId: string): Promise<unknown> => {
    if (!isUuid(actorAuthUserId)) {
      throw Object.assign(new Error("Founder authorization required."), { statusCode: 403 });
    }
    const response = await fetcher(new URL(`/rest/v1/rpc/${rpcName}`, config.url), {
      method: "POST",
      headers: {
        apikey: config.secretKey!,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_actor_auth_user_id: actorAuthUserId }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw Object.assign(new Error("Founder authorization was denied."), { statusCode: response.status });
      }
      throw new Error("Platform subscription administration request failed.");
    }
    return await response.json() as unknown;
  };
}

export function createPlatformSubscriptionPlansReader(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminRpc(config, "platform_admin_list_subscription_plans");
  return (input: { actorAuthUserId: string }) => command(input.actorAuthUserId);
}

export function createPlatformSchoolSubscriptionsReader(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminRpc(config, "platform_admin_list_school_subscriptions");
  return (input: { actorAuthUserId: string }) => command(input.actorAuthUserId);
}

export function createPlatformControlCentreOverviewReader(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminCommand(config, "platform_admin_control_centre_overview");
  return (input: { actorAuthUserId: string }) => command(input.actorAuthUserId, {});
}

export function createPlatformUserDirectoryReader(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminCommand(config, "platform_admin_list_users");
  return (input: { actorAuthUserId: string; search?: string; limit: number; offset: number }) =>
    command(input.actorAuthUserId, {
      p_search: input.search ?? null, p_limit: input.limit, p_offset: input.offset,
    });
}

export function createPlatformAuditEventsReader(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminCommand(config, "platform_admin_list_audit_events");
  return (input: { actorAuthUserId: string; search?: string; schoolId?: string; limit: number; offset: number }) =>
    command(input.actorAuthUserId, {
      p_search: input.search ?? null, p_school_id: input.schoolId ?? null,
      p_limit: input.limit, p_offset: input.offset,
    });
}


function createPlatformAdminCommand(config: SupabaseAdapterConfig, rpcName: string) {
  if (!config.secretKey) throw new Error("SUPABASE_SECRET_KEY is required for platform billing administration.");
  const fetcher = config.fetcher ?? fetch;
  return async (actorAuthUserId: string, args: Record<string, unknown>): Promise<unknown> => {
    if (!isUuid(actorAuthUserId)) {
      throw Object.assign(new Error("Founder authorization required."), { statusCode: 403 });
    }
    const response = await fetcher(new URL(`/rest/v1/rpc/${rpcName}`, config.url), {
      method: "POST",
      headers: {
        apikey: config.secretKey!,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_actor_auth_user_id: actorAuthUserId, ...args }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw Object.assign(new Error("Founder authorization was denied."), { statusCode: response.status });
      }
      throw new Error("Platform subscription administration request failed.");
    }
    return await response.json() as unknown;
  };
}


export function createPlatformSupportTicketReader(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminCommand(config, "platform_admin_list_support_tickets");
  return (input: { actorAuthUserId: string; search?: string; status?: string; priority?: string; limit: number; offset: number }) =>
    command(input.actorAuthUserId, { p_search: input.search ?? null, p_status: input.status ?? null,
      p_priority: input.priority ?? null, p_limit: input.limit, p_offset: input.offset });
}

export function createPlatformSupportTicketCreator(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminCommand(config, "platform_admin_create_support_ticket");
  return (input: { actorAuthUserId: string; schoolId: string; reporterName: string; reporterEmail?: string; category: string; priority: string; title: string; description: string }) =>
    command(input.actorAuthUserId, { p_school_id: input.schoolId, p_reporter_name: input.reporterName,
      p_reporter_email: input.reporterEmail ?? null, p_category: input.category, p_priority: input.priority,
      p_title: input.title, p_description: input.description });
}

export function createPlatformSupportTicketUpdater(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminCommand(config, "platform_admin_update_support_ticket");
  return (input: { actorAuthUserId: string; ticketId: string; status?: string; priority?: string; assignee?: string; resolution?: string; reason: string }) =>
    command(input.actorAuthUserId, { p_ticket_id: input.ticketId, p_status: input.status ?? null,
      p_priority: input.priority ?? null, p_assignee: input.assignee ?? null,
      p_resolution: input.resolution ?? null, p_reason: input.reason });
}

export function createPlatformSupportNoteCreator(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminCommand(config, "platform_admin_add_support_note");
  return (input: { actorAuthUserId: string; ticketId: string; body: string }) =>
    command(input.actorAuthUserId, { p_ticket_id: input.ticketId, p_body: input.body });
}

export function createPlatformSubscriptionPlanCreator(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminCommand(config, "platform_admin_create_subscription_plan");
  return (input: { actorAuthUserId: string; requestId: string; code: string; displayName: string; description?: string }) =>
    command(input.actorAuthUserId, {
      p_request_id: input.requestId, p_code: input.code,
      p_display_name: input.displayName, p_description: input.description ?? null,
    });
}

export function createPlatformSubscriptionPlanVersionCreator(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminCommand(config, "platform_admin_create_subscription_plan_version");
  return (input: {
    actorAuthUserId: string; requestId: string; planId: string; currency: string;
    amount: number | null; billingInterval: "monthly" | "termly" | "annual";
    entitlements: Record<string, unknown>; limits: Record<string, unknown>;
  }) => command(input.actorAuthUserId, {
    p_request_id: input.requestId, p_plan_id: input.planId, p_currency: input.currency,
    p_amount: input.amount, p_billing_interval: input.billingInterval,
    p_entitlements: input.entitlements, p_limits: input.limits,
  });
}

export function createPlatformSubscriptionPlanVersionActivator(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminCommand(config, "platform_admin_activate_subscription_plan_version");
  return (input: { actorAuthUserId: string; requestId: string; planVersionId: string; effectiveFrom: string }) =>
    command(input.actorAuthUserId, {
      p_request_id: input.requestId, p_plan_version_id: input.planVersionId,
      p_effective_from: input.effectiveFrom,
    });
}

export function createPlatformSchoolSubscriptionAssigner(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminCommand(config, "platform_admin_assign_school_subscription");
  return (input: {
    actorAuthUserId: string; requestId: string; schoolId: string; planVersionId: string;
    startsAt: string; periodStart: string; periodEnd: string; reason: string;
  }) => command(input.actorAuthUserId, {
    p_request_id: input.requestId, p_school_id: input.schoolId,
    p_plan_version_id: input.planVersionId, p_starts_at: input.startsAt,
    p_period_start: input.periodStart, p_period_end: input.periodEnd,
    p_reason: input.reason,
  });
}

export function createPlatformSubscriptionInvoiceIssuer(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminCommand(config, "platform_admin_issue_subscription_invoice");
  return (input: {
    actorAuthUserId: string; requestId: string; subscriptionId: string;
    dueAt: string; taxAmount: string; reason: string;
  }) => command(input.actorAuthUserId, {
    p_request_id: input.requestId, p_subscription_id: input.subscriptionId,
    p_due_at: input.dueAt, p_tax_amount: input.taxAmount, p_reason: input.reason,
  });
}

export function createPlatformSubscriptionPaymentConfirmer(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminCommand(config, "platform_admin_confirm_subscription_payment");
  return (input: {
    actorAuthUserId: string; requestId: string; invoiceId: string; amount: string;
    currency: string; paymentReference: string; receivedAt: string; reason: string;
  }) => command(input.actorAuthUserId, {
    p_request_id: input.requestId, p_invoice_id: input.invoiceId,
    p_amount: input.amount, p_currency: input.currency,
    p_payment_reference: input.paymentReference, p_received_at: input.receivedAt,
    p_reason: input.reason,
  });
}

export function createPlatformSubscriptionInvoicesReader(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminRpc(config, "platform_admin_list_subscription_invoices");
  return (input: { actorAuthUserId: string }) => command(input.actorAuthUserId);
}


/**
 * Subscription entitlement checks run with the authenticated user's JWT.
 * The database wrapper derives auth.uid() itself; no browser-supplied actor ID
 * or service-role key is used for this read-only decision.
 */
export function createSchoolEntitlementChecker(config: SupabaseAdapterConfig) {
  const fetcher = config.fetcher ?? fetch;
  return async (input: { accessToken: string; schoolId: string; entitlementKey: string }): Promise<unknown> => {
    if (input.accessToken.length < 20 || !isUuid(input.schoolId)
      || !/^[a-z][a-z0-9_-]{0,63}$/.test(input.entitlementKey)) {
      throw Object.assign(new Error("An authenticated user, school and entitlement key are required."), { statusCode: 400 });
    }
    const response = await fetcher(new URL("/rest/v1/rpc/platform_check_my_school_entitlement", config.url), {
      method: "POST",
      headers: {
        apikey: config.publishableKey,
        authorization: `Bearer ${input.accessToken}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_school_id: input.schoolId,
        p_entitlement_key: input.entitlementKey,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw Object.assign(new Error("School subscription access was denied."), { statusCode: response.status });
      }
      throw new Error("School subscription access could not be verified.");
    }
    return await response.json() as unknown;
  };
}


export type SchoolNoticeSmsDispatcher = (input: {
  schoolId: string;
  noticeId: string;
  accessToken: string;
}) => Promise<{ queued: number; failed: number; batches: number }>;

type ClaimedNoticeSmsRecipient = {
  delivery_id: string;
  guardian_id: string;
  phone: string;
  notice_title: string;
};

function normalizeMalawiSmsNumber(value: string): string | null {
  const compact = value.replace(/[\s()-]/g, "");
  const e164 = compact.startsWith("0") ? `+265${compact.slice(1)}`
    : compact.startsWith("265") ? `+${compact}` : compact;
  return /^\+265[0-9]{9}$/.test(e164) ? e164 : null;
}

/**
 * Dispatches only recipient rows atomically claimed by the authenticated
 * school's permission-checked database RPC. TumaSend credentials never leave
 * this server adapter or appear in request logs/responses.
 */
export function createTumaSendSchoolNoticeSmsDispatcher(
  config: SupabaseAdapterConfig,
  tumasendApiKey: string,
  senderId: string,
): SchoolNoticeSmsDispatcher {
  const api = createDataApi(config);
  const fetcher = config.fetcher ?? fetch;

  return async ({ schoolId, noticeId, accessToken }) => {
    if (!tumasendApiKey.startsWith("ts_test_")) {
      throw Object.assign(
        new Error("EduManager is in TumaSend test mode until KYC and sender approval are complete. Configure a TumaSend ts_test_ API key."),
        { statusCode: 503 },
      );
    }
    if (!isUuid(schoolId) || !isUuid(noticeId) || accessToken.length < 20) {
      throw Object.assign(new Error("A valid authenticated school and notice are required."), { statusCode: 400 });
    }

    const recipients = await api.request<unknown>(
      "/rest/v1/rpc/claim_school_notice_sms_recipients",
      accessToken,
      { method: "POST", body: JSON.stringify({ p_school_id: schoolId, p_notice_id: noticeId }) },
    );
    if (!Array.isArray(recipients)) throw new Error("The SMS recipient queue could not be read.");
    if (recipients.length === 0) return { queued: 0, failed: 0, batches: 0 };

    const rows = recipients.filter((row): row is ClaimedNoticeSmsRecipient =>
      isRecord(row) && isUuid(row.delivery_id) && typeof row.phone === "string"
      && typeof row.notice_title === "string"
    );
    if (rows.length !== recipients.length) throw new Error("The SMS recipient queue returned invalid records.");

    const recordBatch = async (ids: string[], status: "sent" | "failed", batchId: string | null, reason: string | null) => {
      await api.request<unknown>("/rest/v1/rpc/record_school_notice_sms_batch", accessToken, {
        method: "POST",
        body: JSON.stringify({
          p_school_id: schoolId, p_notice_id: noticeId, p_delivery_ids: ids,
          p_status: status, p_batch_id: batchId, p_failure_reason: reason,
        }),
      });
    };

    let queued = 0;
    let failed = 0;
    let batches = 0;
    const valid: Array<{ row: ClaimedNoticeSmsRecipient; phone: string }> = [];
    for (const row of rows) {
      const phone = normalizeMalawiSmsNumber(row.phone);
      if (phone) valid.push({ row, phone });
      else {
        await recordBatch([row.delivery_id], "failed", null, "Guardian phone number is not a valid Malawi mobile number.");
        failed++;
      }
    }

    for (let offset = 0; offset < valid.length; offset += 1000) {
      const chunk = valid.slice(offset, offset + 1000);
      const ids = chunk.map(item => item.row.delivery_id);
      const firstRecipient = chunk[0];
      if (!firstRecipient) continue;
      const title = firstRecipient.row.notice_title.trim();
      // SMS is a concise alert; the full notice stays in the authenticated
      // parent portal. Keep the message short to control per-recipient cost.
      // Keep this template below one GSM-7 or UCS-2 segment, including Unicode titles.
      // One accepted recipient therefore consumes exactly one SMS segment credit.
      const shortTitle = Array.from(title).slice(0, 18).join("");
      const message = `EduManager: ${shortTitle} - Parent Portal`;

      if (offset > 0) await new Promise(resolve => setTimeout(resolve, 120));
      let response: Response;
      try {
        response = await fetcher("https://gateway.tumasend.com/api/v1/send/sms", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-api-key": tumasendApiKey },
          body: JSON.stringify({ from: senderId, recipients: chunk.map(item => item.phone), message }),
          signal: AbortSignal.timeout(20000),
        });
      } catch {
        // A timeout is ambiguous: TumaSend may have accepted the batch. Keep
        // rows queued so a retry cannot accidentally send duplicate notices.
        throw new Error("TumaSend did not confirm the batch result. Check the TumaSend dashboard before retrying.");
      }
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status >= 500) {
          // A provider 5xx can also be ambiguous; leave rows queued for review.
          throw new Error("TumaSend returned an uncertain server response. Check its dashboard before retrying.");
        }
        const providerMessage = isRecord(payload) && typeof payload.message === "string"
          ? payload.message.slice(0, 400) : `TumaSend returned HTTP ${response.status}.`;
        await recordBatch(ids, "failed", null, providerMessage);
        failed += chunk.length;
        continue;
      }
      if (!isRecord(payload) || payload.success !== true
        || typeof payload.batch_id !== "string" || payload.batch_id.length < 1) {
        // A 2xx response without a usable batch ID may still represent an
        // accepted send. Do not make it retryable until reconciled.
        throw new Error("TumaSend returned an incomplete batch receipt. Check its dashboard before retrying.");
      }
      // Do not convert a successful provider acceptance into a retryable
      // failure if persistence fails: that could duplicate messages.
      await recordBatch(ids, "sent", payload.batch_id, null);
      queued += chunk.length;
      batches++;
    }

    return { queued, failed, batches };
  };
}




// ───────────────────────────── Prepaid school SMS credits ─────────────────────────────
export function createSchoolSmsWalletReader(config: SupabaseAdapterConfig) {
  const api = createDataApi(config);
  return async (input: { schoolId: string; accessToken: string }): Promise<unknown> => {
    if (!isUuid(input.schoolId) || input.accessToken.length < 20) {
      throw Object.assign(new Error("A valid authenticated school is required."), { statusCode: 400 });
    }
    const wallet = await api.request<unknown>("/rest/v1/rpc/get_school_sms_wallet", input.accessToken, {
      method: "POST", body: JSON.stringify({ p_school_id: input.schoolId }),
    });
    if (!isRecord(wallet)) throw new Error("SMS credit information is unavailable.");
    return wallet;
  };
}

export function createSchoolSmsCheckoutIntentCreator(config: SupabaseAdapterConfig) {
  const rpc = createPayChanguServiceRpc(config, "create_school_sms_checkout_intent");
  return (input: { schoolId: string; credits: number; txRef: string; idempotencyKey: string }) =>
    rpc({ p_school_id: input.schoolId, p_credits: input.credits, p_tx_ref: input.txRef, p_idempotency_key: input.idempotencyKey });
}

export function createSchoolSmsCheckoutAttacher(config: SupabaseAdapterConfig) {
  const rpc = createPayChanguServiceRpc(config, "attach_school_sms_checkout");
  return (input: { txRef: string; checkoutUrl: string }) =>
    rpc({ p_tx_ref: input.txRef, p_checkout_url: input.checkoutUrl });
}

export type TumaSendDeliveryEventRecorder = (input: {
  batchId: string;
  recipient: string;
  status: "delivered" | "failed";
}) => Promise<number>;

/** Applies verified TumaSend webhooks using the server-only Supabase secret key. */
export function createTumaSendDeliveryEventRecorder(config: SupabaseAdapterConfig): TumaSendDeliveryEventRecorder {
  if (!config.secretKey) throw new Error("SUPABASE_SECRET_KEY is required for TumaSend delivery webhooks.");
  const fetcher = config.fetcher ?? fetch;
  return async ({ batchId, recipient, status }) => {
    const response = await fetcher(new URL("/rest/v1/rpc/apply_tumasend_sms_delivery_event", config.url), {
      method: "POST",
      headers: {
        apikey: config.secretKey!,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_batch_id: batchId, p_recipient: recipient, p_status: status }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error("TumaSend delivery status could not be recorded.");
    const result: unknown = await response.json();
    return typeof result === "number" && Number.isInteger(result) ? result : 0;
  };
}


function createPayChanguServiceRpc(config: SupabaseAdapterConfig, rpcName: string) {
  if (!config.secretKey) throw new Error("SUPABASE_SECRET_KEY is required for PayChangu subscription payments.");
  const fetcher = config.fetcher ?? fetch;
  return async (args: Record<string, unknown>): Promise<unknown> => {
    const response = await fetcher(new URL(`/rest/v1/rpc/${rpcName}`, config.url), {
      method: "POST",
      headers: {
        apikey: config.secretKey!,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error("EduManager PayChangu payment storage request failed.");
    return await response.json() as unknown;
  };
}

export function createPayChanguCheckoutIntentCreator(config: SupabaseAdapterConfig) {
  const rpc = createPayChanguServiceRpc(config, "create_school_paychangu_checkout_intent");
  return (input: { schoolId: string; planVersionId: string; txRef: string; idempotencyKey: string }) =>
    rpc({
      p_school_id: input.schoolId, p_plan_version_id: input.planVersionId,
      p_tx_ref: input.txRef, p_idempotency_key: input.idempotencyKey,
    });
}

export function createPayChanguCheckoutAttacher(config: SupabaseAdapterConfig) {
  const rpc = createPayChanguServiceRpc(config, "attach_school_paychangu_checkout");
  return (input: { txRef: string; checkoutUrl: string }) =>
    rpc({ p_tx_ref: input.txRef, p_checkout_url: input.checkoutUrl });
}

export function createPayChanguCheckoutIntentReader(config: SupabaseAdapterConfig) {
  const subscriptionRpc = createPayChanguServiceRpc(config, "get_school_paychangu_checkout_intent");
  const smsRpc = createPayChanguServiceRpc(config, "get_school_sms_checkout_intent");
  return (input: { txRef: string }) => input.txRef.startsWith("sms_")
    ? smsRpc({ p_tx_ref: input.txRef }) : subscriptionRpc({ p_tx_ref: input.txRef });
}

export function createPayChanguPaymentConfirmer(config: SupabaseAdapterConfig) {
  const subscriptionRpc = createPayChanguServiceRpc(config, "confirm_school_paychangu_payment");
  const smsRpc = createPayChanguServiceRpc(config, "confirm_school_sms_payment");
  return (input: { txRef: string; providerReference: string; amount: number; currency: string; mode: string }) =>
    input.txRef.startsWith("sms_")
      ? smsRpc({
          p_tx_ref: input.txRef, p_provider_reference: input.providerReference,
          p_paid_amount: input.amount, p_currency: input.currency, p_provider_mode: input.mode,
        })
      : subscriptionRpc({
          p_tx_ref: input.txRef, p_provider_reference: input.providerReference,
          p_paid_amount: input.amount, p_currency: input.currency, p_provider_mode: input.mode,
        });
}


export function createSchoolPayChanguCheckoutOptionsReader(config: SupabaseAdapterConfig) {
  const rpc = createPayChanguServiceRpc(config, "list_school_paychangu_checkout_options");
  return () => rpc({});
}


/** Founder-only read/write access to platform subscription duration settings. */
export function createPlatformSubscriptionBillingSettingsReader(config: SupabaseAdapterConfig) {
  const command = createPlatformAdminRpc(config, "platform_admin_get_subscription_billing_settings");
  return (input: { actorAuthUserId: string }) => command(input.actorAuthUserId);
}

export function createPlatformSubscriptionBillingSettingsUpdater(config: SupabaseAdapterConfig) {
  const rpc = createPayChanguServiceRpc(config, "platform_admin_update_subscription_billing_settings");
  return (input: {
    actorAuthUserId: string; requestId: string; monthlyDurationMonths: number;
    termlyDurationMonths: number; annualDurationMonths: number; reason: string;
  }) => rpc({
    p_actor_auth_user_id: input.actorAuthUserId,
    p_request_id: input.requestId,
    p_monthly_duration_months: input.monthlyDurationMonths,
    p_termly_duration_months: input.termlyDurationMonths,
    p_annual_duration_months: input.annualDurationMonths,
    p_reason: input.reason,
  });
}


export type FinanceExpenseWorkspaceReader = (input: { schoolId: string; accessToken: string }) => Promise<{
  suppliers: unknown[]; expenses: unknown[]; expenseAccounts: unknown[]; paymentAccounts: unknown[]; costCentres: unknown[];
} | null>;
export type FinanceSupplierCreator = (input: {
  schoolId: string; supplierName: string; contactName: string; email: string; phone: string;
  taxReference: string; notes: string; accessToken: string;
}) => Promise<unknown | null>;
export type FinanceExpenseCreator = (input: {
  schoolId: string; supplierId: string | null; description: string; expenseDate: string;
  dueDate: string | null; amount: number; currencyCode: string; expenseAccountId: string; costCentreId: string | null;
  reference: string; notes: string; accessToken: string;
}) => Promise<unknown | null>;
export type FinanceExpenseReviewer = (input: {
  schoolId: string; expenseId: string; decision: "approve" | "reject"; reason: string; accessToken: string;
}) => Promise<unknown | null>;
export type FinanceExpensePayer = (input: {
  schoolId: string; expenseId: string; paymentAccountId: string; paymentMethod: string;
  paidAt: string; paymentReference: string; accessToken: string;
}) => Promise<unknown | null>;

export function createSupabaseFinanceExpenseWorkspaceReader(config: SupabaseAdapterConfig): FinanceExpenseWorkspaceReader {
  const api = createDataApi(config);
  return async ({ schoolId, accessToken }) => {
    if (!isUuid(schoolId) || accessToken.length < 20) return null;
    const scope = new URLSearchParams({ school_id: `eq.${schoolId}` });
    const [suppliers, expenses, accounts, costCentres] = await Promise.all([
      api.request<unknown>(`/rest/v1/school_finance_suppliers?select=id,supplier_name,contact_name,email,phone,tax_reference,status,created_at&${scope.toString()}&order=supplier_name.asc`, accessToken),
      api.request<unknown>(`/rest/v1/school_finance_expenses?select=id,expense_number,supplier_id,description,expense_date,due_date,amount,currency_code,expense_account_id,cost_centre_id,status,reference,notes,rejection_reason,journal_entry_id,payment_journal_entry_id,payment_account_id,payment_method,payment_reference,paid_at,created_at,reviewed_at&${scope.toString()}&order=expense_date.desc,created_at.desc&limit=500`, accessToken),
      api.request<unknown>(`/rest/v1/school_chart_of_accounts?select=id,account_code,account_name,account_type,system_key,is_active,allow_posting&${scope.toString()}&is_active=eq.true&allow_posting=eq.true&order=account_code.asc`, accessToken),
      api.request<unknown>(`/rest/v1/school_finance_cost_centres?select=id,cost_centre_code,cost_centre_name,description,is_active&${scope.toString()}&is_active=eq.true&order=cost_centre_name.asc`, accessToken),
    ]);
    if (![suppliers, expenses, accounts, costCentres].every(Array.isArray)) return null;
    const chart = accounts as Record<string, unknown>[];
    return {
      suppliers: suppliers as unknown[], expenses: expenses as unknown[], costCentres: costCentres as unknown[],
      expenseAccounts: chart.filter(a => a.account_type === "expense"),
      paymentAccounts: chart.filter(a => a.account_type === "asset" && ["cash_on_hand","bank_accounts","mobile_money_clearing"].includes(String(a.system_key))),
    };
  };
}

export function createSupabaseFinanceSupplierCreator(config: SupabaseAdapterConfig): FinanceSupplierCreator {
  const api = createDataApi(config);
  return async ({ schoolId, supplierName, contactName, email, phone, taxReference, notes, accessToken }) => {
    if (!isUuid(schoolId) || accessToken.length < 20 || supplierName.trim().length < 2) return null;
    return await api.request<unknown>("/rest/v1/rpc/create_school_finance_supplier", accessToken, {
      method: "POST", body: JSON.stringify({
        p_school_id: schoolId, p_supplier_name: supplierName, p_contact_name: contactName || null,
        p_email: email || null, p_phone: phone || null, p_tax_reference: taxReference || null, p_notes: notes || null,
      }),
    });
  };
}

export function createSupabaseFinanceExpenseCreator(config: SupabaseAdapterConfig): FinanceExpenseCreator {
  const api = createDataApi(config);
  return async ({ schoolId, supplierId, description, expenseDate, dueDate, amount, currencyCode, expenseAccountId, costCentreId, reference, notes, accessToken }) => {
    if (!isUuid(schoolId) || (supplierId !== null && !isUuid(supplierId)) || !isUuid(expenseAccountId) || (costCentreId !== null && !isUuid(costCentreId))
      || accessToken.length < 20 || !Number.isFinite(amount) || amount <= 0) return null;
    return await api.request<unknown>("/rest/v1/rpc/create_school_finance_expense", accessToken, {
      method: "POST", body: JSON.stringify({
        p_school_id: schoolId, p_supplier_id: supplierId, p_description: description,
        p_expense_date: expenseDate, p_due_date: dueDate, p_amount: amount,
        p_currency_code: currencyCode, p_expense_account_id: expenseAccountId, p_cost_centre_id: costCentreId,
        p_reference: reference || null, p_notes: notes || null,
      }),
    });
  };
}

export function createSupabaseFinanceExpenseReviewer(config: SupabaseAdapterConfig): FinanceExpenseReviewer {
  const api = createDataApi(config);
  return async ({ schoolId, expenseId, decision, reason, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(expenseId) || accessToken.length < 20) return null;
    return await api.request<unknown>("/rest/v1/rpc/review_school_finance_expense", accessToken, {
      method: "POST", body: JSON.stringify({
        p_school_id: schoolId, p_expense_id: expenseId, p_decision: decision, p_reason: reason || null,
      }),
    });
  };
}

export function createSupabaseFinanceExpensePayer(config: SupabaseAdapterConfig): FinanceExpensePayer {
  const api = createDataApi(config);
  return async ({ schoolId, expenseId, paymentAccountId, paymentMethod, paidAt, paymentReference, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(expenseId) || !isUuid(paymentAccountId) || accessToken.length < 20) return null;
    return await api.request<unknown>("/rest/v1/rpc/pay_school_finance_expense", accessToken, {
      method: "POST", body: JSON.stringify({
        p_school_id: schoolId, p_expense_id: expenseId, p_payment_account_id: paymentAccountId,
        p_payment_method: paymentMethod, p_paid_at: paidAt, p_payment_reference: paymentReference || null,
      }),
    });
  };
}


export type FinanceIncomeWorkspaceReader = (input: { schoolId: string; accessToken: string }) => Promise<{
  incomeRecords: unknown[]; incomeAccounts: unknown[]; depositAccounts: unknown[];
} | null>;
export type FinanceIncomeRecorder = (input: {
  schoolId: string; incomeSource: string; description: string; incomeDate: string; amount: number;
  currencyCode: string; incomeAccountId: string; depositAccountId: string; paymentMethod: string;
  reference: string; notes: string; accessToken: string;
}) => Promise<unknown | null>;
export type FinanceIncomeReverser = (input: { schoolId: string; incomeId: string; reversalDate: string; reason: string; confirmCashEffect: boolean; accessToken: string }) => Promise<unknown | null>;

export function createSupabaseFinanceIncomeWorkspaceReader(config: SupabaseAdapterConfig): FinanceIncomeWorkspaceReader {
  const api = createDataApi(config);
  return async ({ schoolId, accessToken }) => {
    if (!isUuid(schoolId) || accessToken.length < 20) return null;
    const scope = new URLSearchParams({ school_id: `eq.${schoolId}` });
    const [incomeRecords, accounts] = await Promise.all([
      api.request<unknown>(`/rest/v1/school_finance_income_records?select=id,income_number,income_source,description,income_date,amount,currency_code,income_account_id,deposit_account_id,payment_method,reference,notes,journal_entry_id,recorded_by,created_at,reversed_at,reversed_by,reversal_journal_entry_id,reversal_reason,reversal_cash_effect_confirmed&${scope.toString()}&order=income_date.desc,created_at.desc&limit=500`, accessToken),
      api.request<unknown>(`/rest/v1/school_chart_of_accounts?select=id,account_code,account_name,account_type,system_key,is_active,allow_posting&${scope.toString()}&is_active=eq.true&allow_posting=eq.true&order=account_code.asc`, accessToken),
    ]);
    if (!Array.isArray(incomeRecords) || !Array.isArray(accounts)) return null;
    const chart = accounts as Record<string, unknown>[];
    return {
      incomeRecords: incomeRecords as unknown[],
      incomeAccounts: chart.filter(a => a.account_type === "income"),
      depositAccounts: chart.filter(a => a.account_type === "asset" && ["cash_on_hand","bank_accounts","mobile_money_clearing"].includes(String(a.system_key))),
    };
  };
}

export function createSupabaseFinanceIncomeRecorder(config: SupabaseAdapterConfig): FinanceIncomeRecorder {
  const api = createDataApi(config);
  return async ({ schoolId, incomeSource, description, incomeDate, amount, currencyCode, incomeAccountId, depositAccountId, paymentMethod, reference, notes, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(incomeAccountId) || !isUuid(depositAccountId)
      || accessToken.length < 20 || !Number.isFinite(amount) || amount <= 0) return null;
    return await api.request<unknown>("/rest/v1/rpc/record_school_finance_income", accessToken, {
      method: "POST", body: JSON.stringify({
        p_school_id: schoolId, p_income_source: incomeSource, p_description: description,
        p_income_date: incomeDate, p_amount: amount, p_currency_code: currencyCode,
        p_income_account_id: incomeAccountId, p_deposit_account_id: depositAccountId,
        p_payment_method: paymentMethod, p_reference: reference || null, p_notes: notes || null,
      }),
    });
  };
}

export function createSupabaseFinanceIncomeReverser(config: SupabaseAdapterConfig): FinanceIncomeReverser {
  const api = createDataApi(config);
  return async ({ schoolId, incomeId, reversalDate, reason, confirmCashEffect, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(incomeId) || accessToken.length < 20
      || !/^\d{4}-\d{2}-\d{2}$/.test(reversalDate) || confirmCashEffect !== true || reason.trim().length < 3) return null;
    return api.request<unknown>("/rest/v1/rpc/reverse_school_finance_income", accessToken, {
      method: "POST", body: JSON.stringify({
        p_school_id: schoolId, p_income_id: incomeId, p_reversal_date: reversalDate, p_reason: reason.trim(), p_cash_effect_confirmed: confirmCashEffect,
      }),
    });
  };
}

export type FinanceFeeChargePoster = (input: { schoolId: string; chargeId: string; periodId: string; entryDate: string; accessToken: string }) => Promise<unknown>;
export function createSupabaseFinanceFeeChargePoster(config: SupabaseAdapterConfig): FinanceFeeChargePoster {
  const api = createDataApi(config);
  return async ({ schoolId, chargeId, periodId, entryDate, accessToken }) =>
    api.request<unknown>("/rest/v1/rpc/post_student_fee_charge", accessToken, {
      method: "POST", body: JSON.stringify({ p_school_id: schoolId, p_charge_id: chargeId, p_period_id: periodId, p_entry_date: entryDate }),
    });
}
export type FinanceFeeReceiptPoster = (input: { schoolId: string; paymentId: string; periodId: string; depositAccountId: string; entryDate: string; allocations: { chargeId: string; amount: number }[]; accessToken: string }) => Promise<unknown>;
export function createSupabaseFinanceFeeReceiptPoster(config: SupabaseAdapterConfig): FinanceFeeReceiptPoster {
  const api = createDataApi(config);
  return async ({ schoolId, paymentId, periodId, depositAccountId, entryDate, allocations, accessToken }) =>
    api.request<unknown>("/rest/v1/rpc/allocate_and_post_fee_receipt", accessToken, {
      method: "POST", body: JSON.stringify({ p_school_id: schoolId, p_payment_id: paymentId, p_period_id: periodId, p_deposit_account_id: depositAccountId, p_entry_date: entryDate, p_allocations: allocations }),
    });
}

export type FinanceFeeWorkspaceReader = (input: { schoolId: string; accessToken: string }) => Promise<unknown>;
export function createSupabaseFinanceFeeWorkspaceReader(config: SupabaseAdapterConfig): FinanceFeeWorkspaceReader {
  const api = createDataApi(config);
  return async ({ schoolId, accessToken }) => api.request<unknown>("/rest/v1/rpc/get_fee_accounting_workspace", accessToken, {
    method: "POST", body: JSON.stringify({ p_school_id: schoolId }),
  });
}

export type FinanceFeeMapping = (input: { schoolId: string; accessToken: string; categoryId?: string; incomeAccountId?: string }) => Promise<unknown>;
export function createSupabaseFinanceFeeMapping(config: SupabaseAdapterConfig): FinanceFeeMapping {
  const api = createDataApi(config);
  return async ({ schoolId, accessToken, categoryId, incomeAccountId }) =>
    api.request<unknown>("/rest/v1/rpc/" + (categoryId ? "configure_fee_income_account" : "get_fee_account_mapping_workspace"), accessToken, {
      method: "POST", body: JSON.stringify({ p_school_id: schoolId, ...(categoryId ? { p_category_id: categoryId, p_income_account_id: incomeAccountId } : {}) }),
    });
}

export type FinanceManualJournalReverser = (input: { schoolId: string; journalId: string; periodId: string; entryDate: string; reason: string; confirmCashEffect: boolean; accessToken: string }) => Promise<unknown>;
export function createSupabaseFinanceManualJournalReverser(config: SupabaseAdapterConfig): FinanceManualJournalReverser {
  const api = createDataApi(config);
  return async ({ schoolId, journalId, periodId, entryDate, reason, confirmCashEffect, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(journalId) || !isUuid(periodId) || accessToken.length < 20
      || confirmCashEffect !== true || !/^\d{4}-\d{2}-\d{2}$/.test(entryDate)
      || reason.trim().length < 3 || reason.trim().length > 400) return null;
    return api.request<unknown>("/rest/v1/rpc/reverse_manual_finance_journal", accessToken, {
      method: "POST", body: JSON.stringify({ p_school_id: schoolId, p_journal_id: journalId, p_period_id: periodId, p_entry_date: entryDate, p_reason: reason.trim(), p_cash_effect_confirmed: confirmCashEffect }),
    });
  };
}

export type FinanceStatementReader = (input: { schoolId: string; periodId: string; accessToken: string }) => Promise<unknown | null>;
export function createSupabaseFinanceStatementReader(config: SupabaseAdapterConfig): FinanceStatementReader {
  const api = createDataApi(config);
  return async ({ schoolId, periodId, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(periodId) || accessToken.length < 20) return null;
    return api.request<unknown>("/rest/v1/rpc/get_school_financial_statements", accessToken, {
      method: "POST", body: JSON.stringify({ p_school_id: schoolId, p_period_id: periodId }),
    });
  };
}


export type FinanceBudgetWorkspaceReader = (input: { schoolId: string; accessToken: string }) => Promise<unknown | null>;
export function createSupabaseFinanceBudgetWorkspaceReader(config: SupabaseAdapterConfig): FinanceBudgetWorkspaceReader {
  const api = createDataApi(config);
  return async ({ schoolId, accessToken }) => {
    if (!isUuid(schoolId) || accessToken.length < 20) return null;
    return api.request<unknown>("/rest/v1/rpc/get_school_finance_budget_workspace", accessToken, {
      method: "POST", body: JSON.stringify({ p_school_id: schoolId }),
    });
  };
}
export type FinanceBudgetCreator = (input: { schoolId: string; periodId: string; budgetName: string; lines: { accountId: string; costCentreId: string; department: string; amount: number; notes?: string }[]; accessToken: string }) => Promise<unknown | null>;
export function createSupabaseFinanceBudgetCreator(config: SupabaseAdapterConfig): FinanceBudgetCreator {
  const api = createDataApi(config);
  return async ({ schoolId, periodId, budgetName, lines, accessToken }) => {
    if (!isUuid(schoolId) || !isUuid(periodId) || accessToken.length < 20) return null;
    return api.request<unknown>("/rest/v1/rpc/create_school_finance_budget", accessToken, {
      method: "POST", body: JSON.stringify({ p_school_id: schoolId, p_financial_period_id: periodId, p_budget_name: budgetName, p_lines: lines.map(line => ({ accountId: line.accountId, costCentreId: line.costCentreId, department: line.department, amount: line.amount, notes: line.notes ?? "" })) }),
    });
  };
}

export type FinanceCostCentreCreator = (input: { schoolId: string; code: string; name: string; description: string; accessToken: string }) => Promise<unknown | null>;
export function createSupabaseFinanceCostCentreCreator(config: SupabaseAdapterConfig): FinanceCostCentreCreator {
  const api = createDataApi(config);
  return async ({ schoolId, code, name, description, accessToken }) => {
    if (!isUuid(schoolId) || accessToken.length < 20) return null;
    return api.request<unknown>("/rest/v1/rpc/create_school_finance_cost_centre", accessToken, { method: "POST", body: JSON.stringify({ p_school_id: schoolId, p_cost_centre_code: code, p_cost_centre_name: name, p_description: description }) });
  };
}

export type FinanceCostCentreReader = (input: { schoolId: string; accessToken: string }) => Promise<unknown[] | null>;
export function createSupabaseFinanceCostCentreReader(config: SupabaseAdapterConfig): FinanceCostCentreReader {
  const api = createDataApi(config);
  return async ({ schoolId, accessToken }) => {
    if (!isUuid(schoolId) || accessToken.length < 20) return null;
    const scope = new URLSearchParams({ school_id: `eq.${schoolId}`, is_active: "eq.true" });
    const rows = await api.request<unknown>(`/rest/v1/school_finance_cost_centres?select=id,cost_centre_code,cost_centre_name,description,is_active&${scope.toString()}&order=cost_centre_name.asc`, accessToken);
    return Array.isArray(rows) ? rows : null;
  };
}


export type FinanceReconciliationWorkspaceReader = (input: {
  schoolId: string; reconciliationId?: string; accessToken: string;
}) => Promise<{ accounts: unknown[]; periods: unknown[]; reconciliations: unknown[]; lines: unknown[]; ledgerEntries: unknown[]; ledgerLines: unknown[]; matchedLedgerLineIds: string[]; events: unknown[] } | null>;

export function createSupabaseFinanceReconciliationWorkspaceReader(config: SupabaseAdapterConfig): FinanceReconciliationWorkspaceReader {
  const api = createDataApi(config);
  return async ({ schoolId, reconciliationId, accessToken }) => {
    if (!isUuid(schoolId) || accessToken.length < 20 || (reconciliationId && !isUuid(reconciliationId))) return null;
    const school = new URLSearchParams({ school_id: `eq.${schoolId}` });
    const [accounts, periods, reconciliations] = await Promise.all([
      api.requestAll<unknown>(`/rest/v1/school_chart_of_accounts?select=id,school_id,account_code,account_name,account_type,system_key,is_active&${school.toString()}&account_type=eq.asset&system_key=in.(cash_on_hand,bank_accounts,mobile_money_clearing)&is_active=eq.true&order=account_code.asc,id.asc`, accessToken),
      api.requestAll<unknown>(`/rest/v1/school_financial_periods?select=id,name,period_start,period_end,status&${school.toString()}&order=period_start.desc,id.asc`, accessToken),
      api.requestAll<unknown>(`/rest/v1/school_finance_reconciliations?select=id,account_id,financial_period_id,statement_start,statement_end,opening_balance,closing_balance,currency_code,source_type,source_name,status,created_at,completed_at&${school.toString()}&order=statement_end.desc,created_at.desc,id.asc`, accessToken),
    ]);
    if (!Array.isArray(accounts) || !Array.isArray(periods) || !Array.isArray(reconciliations)) return null;
    const accountRows = accounts as unknown[];
    const periodRows = periods as unknown[];
    const reconciliationRows = reconciliations as unknown[];
    if (!reconciliationId) return { accounts: accountRows, periods: periodRows, reconciliations: reconciliationRows, lines: [], ledgerEntries: [], ledgerLines: [], matchedLedgerLineIds: [], events: [] };
    const scope = new URLSearchParams({ school_id: `eq.${schoolId}`, reconciliation_id: `eq.${reconciliationId}` });
    const sessions = reconciliationRows as Record<string, unknown>[];
    const session = sessions.find(row => row.id === reconciliationId);
    if (!session) return null;
    const [lines, events, matchedRows] = await Promise.all([
      api.requestAll<unknown>(`/rest/v1/school_finance_reconciliation_lines?select=id,line_number,transaction_date,description,external_reference,signed_amount,matched_journal_line_id,matched_at,ignored_at,ignored_reason&${scope.toString()}&order=transaction_date.asc,line_number.asc,id.asc`, accessToken),
      api.requestAll<unknown>(`/rest/v1/school_finance_reconciliation_events?select=id,line_id,actor_user_id,event_type,reason,details,created_at&${scope.toString()}&order=created_at.desc,id.desc`, accessToken),
      api.requestAll<unknown>(`/rest/v1/school_finance_reconciliation_lines?select=matched_journal_line_id&school_id=eq.${schoolId}&matched_journal_line_id=not.is.null&order=id.asc`, accessToken),
    ]);
    if (!Array.isArray(lines) || !Array.isArray(events) || !Array.isArray(matchedRows)) return null;
    const accountId = String(session.account_id);
    const start = String(session.statement_start);
    const end = String(session.statement_end);
    const entryScope = new URLSearchParams({
      school_id: `eq.${schoolId}`, status: "eq.posted",
      entry_date: `gte.${start}`,
    });
    const entries = await api.requestAll<unknown>(`/rest/v1/school_finance_journal_entries?select=id,entry_number,entry_date,description,source_type,status&${entryScope.toString()}&entry_date=lte.${end}&order=entry_date.asc,id.asc`, accessToken);
    if (!Array.isArray(entries)) return null;
    const entryIds = (entries as Record<string, unknown>[]).map(row => row.id).filter((id): id is string => typeof id === "string" && isUuid(id));
    let ledgerLines: unknown[] = [];
    if (entryIds.length) {
      const lineScope = new URLSearchParams({
        school_id: `eq.${schoolId}`, account_id: `eq.${accountId}`,
      });
      const entryIdBatches: string[][] = [];
      for (let index = 0; index < entryIds.length; index += 200) {
        entryIdBatches.push(entryIds.slice(index, index + 200));
      }
      const lineBatches = await Promise.all(entryIdBatches.map(ids =>
        api.requestAll<unknown>(`/rest/v1/school_finance_journal_lines?select=id,journal_entry_id,line_number,description,debit,credit&${lineScope.toString()}&journal_entry_id=in.(${ids.join(",")})&order=journal_entry_id.asc,line_number.asc,id.asc`, accessToken)
      ));
      ledgerLines = lineBatches.flat();
    }
    const matchedLedgerLineIds = (matchedRows as Record<string, unknown>[]).map(row => row.matched_journal_line_id).filter((id): id is string => typeof id === "string");
    return { accounts: accountRows, periods: periodRows, reconciliations: reconciliationRows, lines: lines as unknown[], ledgerEntries: entries as unknown[], ledgerLines, matchedLedgerLineIds, events: events as unknown[] };
  };
}

export type FinanceReconciliationActions = {
  create(input: { schoolId: string; accountId: string; periodId: string; statementStart: string; statementEnd: string; openingBalance: number; closingBalance: number; currencyCode: string; sourceType: "manual" | "csv_import"; sourceName: string; accessToken: string }): Promise<unknown | null>;
  addLine(input: { schoolId: string; reconciliationId: string; transactionDate: string; description: string; signedAmount: number; externalReference: string; accessToken: string }): Promise<unknown | null>;
  importLines(input: { schoolId: string; reconciliationId: string; lines: Array<{ transactionDate: string; description: string; signedAmount: number; externalReference: string }>; sourceName: string; accessToken: string }): Promise<unknown | null>;
  match(input: { schoolId: string; reconciliationId: string; lineId: string; journalLineId: string; accessToken: string }): Promise<unknown | null>;
  unmatch(input: { schoolId: string; reconciliationId: string; lineId: string; reason: string; accessToken: string }): Promise<unknown | null>;
  ignore(input: { schoolId: string; reconciliationId: string; lineId: string; reason: string; accessToken: string }): Promise<unknown | null>;
  complete(input: { schoolId: string; reconciliationId: string; accessToken: string }): Promise<unknown | null>;
};

export function createSupabaseFinanceReconciliationActions(config: SupabaseAdapterConfig): FinanceReconciliationActions {
  const api = createDataApi(config);
  const rpc = (name: string, body: Record<string, unknown>, accessToken: string) =>
    api.request<unknown>(`/rest/v1/rpc/${name}`, accessToken, { method: "POST", body: JSON.stringify(body) });
  return {
    create: async ({ schoolId, accountId, periodId, statementStart, statementEnd, openingBalance, closingBalance, currencyCode, sourceType, sourceName, accessToken }) => {
      if (![schoolId,accountId,periodId].every(isUuid) || accessToken.length<20) return null;
      return rpc("create_school_finance_reconciliation", { p_school_id:schoolId,p_account_id:accountId,p_financial_period_id:periodId,p_statement_start:statementStart,p_statement_end:statementEnd,p_opening_balance:openingBalance,p_closing_balance:closingBalance,p_currency_code:currencyCode,p_source_type:sourceType,p_source_name:sourceName }, accessToken);
    },
    addLine: async ({ schoolId,reconciliationId,transactionDate,description,signedAmount,externalReference,accessToken }) => {
      if (![schoolId,reconciliationId].every(isUuid) || accessToken.length<20) return null;
      return rpc("add_school_finance_reconciliation_line", { p_school_id:schoolId,p_reconciliation_id:reconciliationId,p_transaction_date:transactionDate,p_description:description,p_signed_amount:signedAmount,p_external_reference:externalReference }, accessToken);
    },
    importLines: async ({ schoolId,reconciliationId,lines,sourceName,accessToken }) => {
      if (![schoolId,reconciliationId].every(isUuid) || accessToken.length<20 || !Array.isArray(lines) || lines.length<1 || lines.length>500) return null;
      return rpc("import_school_finance_reconciliation_lines", {
        p_school_id:schoolId,p_reconciliation_id:reconciliationId,
        p_lines:lines.map(line=>({transactionDate:line.transactionDate,description:line.description,signedAmount:line.signedAmount,externalReference:line.externalReference})),
        p_source_name:sourceName,
      }, accessToken);
    },
    match: async ({ schoolId,reconciliationId,lineId,journalLineId,accessToken }) => {
      if (![schoolId,reconciliationId,lineId,journalLineId].every(isUuid) || accessToken.length<20) return null;
      return rpc("match_school_finance_reconciliation_line", { p_school_id:schoolId,p_reconciliation_id:reconciliationId,p_line_id:lineId,p_journal_line_id:journalLineId }, accessToken);
    },
    unmatch: async ({ schoolId,reconciliationId,lineId,reason,accessToken }) => {
      if (![schoolId,reconciliationId,lineId].every(isUuid) || accessToken.length<20) return null;
      return rpc("unmatch_school_finance_reconciliation_line", { p_school_id:schoolId,p_reconciliation_id:reconciliationId,p_line_id:lineId,p_reason:reason }, accessToken);
    },
    ignore: async ({ schoolId,reconciliationId,lineId,reason,accessToken }) => {
      if (![schoolId,reconciliationId,lineId].every(isUuid) || accessToken.length<20) return null;
      return rpc("ignore_school_finance_reconciliation_line", { p_school_id:schoolId,p_reconciliation_id:reconciliationId,p_line_id:lineId,p_reason:reason }, accessToken);
    },
    complete: async ({ schoolId,reconciliationId,accessToken }) => {
      if (![schoolId,reconciliationId].every(isUuid) || accessToken.length<20) return null;
      return rpc("complete_school_finance_reconciliation", { p_school_id:schoolId,p_reconciliation_id:reconciliationId }, accessToken);
    },
  };
}


export function createSchoolPayChanguConnectStateCreator(config: SupabaseAdapterConfig) {
  const rpc = createPayChanguServiceRpc(config, "begin_school_paychangu_connect");
  return (input: { schoolId: string; actorAuthUserId: string; stateHash: string; mode: "test" | "live" }) =>
    rpc({ p_school_id: input.schoolId, p_actor_auth_user_id: input.actorAuthUserId,
      p_state_hash: input.stateHash, p_mode: input.mode });
}
export function createSchoolPayChanguConnectionCompleter(config: SupabaseAdapterConfig) {
  const rpc = createPayChanguServiceRpc(config, "complete_school_paychangu_connect");
  return (input: { stateHash: string; merchantId: string | null; merchantName: string | null;
    merchantEmail: string | null; mode: "test" | "live"; ciphertext: string; iv: string; tag: string }) =>
    rpc({ p_state_hash: input.stateHash, p_merchant_id: input.merchantId,
      p_merchant_name: input.merchantName, p_merchant_email: input.merchantEmail, p_mode: input.mode,
      p_token_ciphertext: input.ciphertext, p_token_iv: input.iv, p_token_tag: input.tag });
}
export function createSchoolPayChanguConnectionReader(config: SupabaseAdapterConfig) {
  const rpc = createPayChanguServiceRpc(config, "get_school_paychangu_connection");
  return (schoolId: string) => rpc({ p_school_id: schoolId });
}
export function createSchoolPayChanguConnectionDisconnector(config: SupabaseAdapterConfig) {
  const rpc = createPayChanguServiceRpc(config, "disconnect_school_paychangu");
  return (schoolId: string) => rpc({ p_school_id: schoolId });
}


export function createSchoolFeePayChanguCheckoutIntentCreator(config: SupabaseAdapterConfig) {
  const rpc = createPayChanguServiceRpc(config, "create_school_fee_paychangu_checkout_intent");
  return (input: { schoolId: string; studentId: string; academicYearId: string; amount: number; txRef: string; idempotencyKey: string; actorAuthUserId: string }) =>
    rpc({ p_school_id: input.schoolId, p_student_id: input.studentId,
      p_academic_year_id: input.academicYearId, p_amount: input.amount,
      p_tx_ref: input.txRef, p_idempotency_key: input.idempotencyKey, p_actor_auth_user_id: input.actorAuthUserId });
}
export function createSchoolFeePayChanguCheckoutAttacher(config: SupabaseAdapterConfig) {
  const rpc = createPayChanguServiceRpc(config, "attach_school_fee_paychangu_checkout");
  return (input: { txRef: string; checkoutUrl: string }) =>
    rpc({ p_tx_ref: input.txRef, p_checkout_url: input.checkoutUrl });
}
export function createSchoolFeePayChanguCheckoutReader(config: SupabaseAdapterConfig) {
  const rpc = createPayChanguServiceRpc(config, "get_school_fee_paychangu_checkout_intent");
  return (txRef: string) => rpc({ p_tx_ref: txRef });
}
export function createSchoolFeePayChanguPaymentConfirmer(config: SupabaseAdapterConfig) {
  const rpc = createPayChanguServiceRpc(config, "confirm_school_fee_paychangu_payment");
  return (input: { txRef: string; providerReference: string; amount: number; currency: string; mode: string }) =>
    rpc({ p_tx_ref: input.txRef, p_provider_reference: input.providerReference,
      p_paid_amount: input.amount, p_currency: input.currency, p_provider_mode: input.mode });
}

export function createSchoolFeePayChanguCheckoutFailureMarker(config: SupabaseAdapterConfig) {
  const rpc = createPayChanguServiceRpc(config, "fail_school_fee_paychangu_checkout");
  return (input: { txRef: string; reason: string }) =>
    rpc({ p_tx_ref: input.txRef, p_reason: input.reason });
}
