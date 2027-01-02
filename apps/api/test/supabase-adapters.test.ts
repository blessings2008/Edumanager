import assert from "node:assert/strict";
import test from "node:test";
import {
  createSupabaseAuthenticationAdapter,
  createFounderSchoolProvisioner,
  createSupabaseSchoolProfileReader,
  createSupabaseSchoolRecordsReader,
  createSupabaseUserSchoolsReader,
  createSupabaseTenantContextResolver,
  createTumaSendSchoolNoticeSmsDispatcher,
} from "../src/persistence/supabase-adapters.js";
import { parseUserSchools } from "../src/domain/user-schools.js";
import {
  createSupabaseParentAccessCodeIssuer,
  createSupabaseParentAccessCodeRevoker,
  createSupabaseParentAccessVerifier,
  createSupabaseParentPortalSessionReader,
  createSupabaseParentPortalSessionRevoker,
  createSupabaseFinanceBalanceReader,
  createSupabaseFinanceAccountPaymentRecorder,
  createSupabaseFinanceInvoiceDraftCreator,
  createSupabaseFinanceInvoiceIssuer,
  createSupabaseFinancePaymentRecorder,
  createSupabaseFinanceExpenseWorkspaceReader,
  createSupabaseFinanceSupplierCreator,
  createSupabaseFinanceExpenseCreator,
  createSupabaseFinanceExpenseReviewer,
  createSupabaseFinanceExpensePayer,
  createSupabaseFinanceIncomeWorkspaceReader,
  createSupabaseFinanceIncomeRecorder,
  createSupabaseFinanceReconciliationWorkspaceReader,
  createSupabaseFinanceReconciliationActions,
  createSupabaseFinanceCatalogReader,
  createSupabaseFinanceCategoryCreator,
  createSupabaseFinanceStructureCreator,
  createPlatformControlCentreOverviewReader,
  createPlatformUserDirectoryReader,
  createPlatformAuditEventsReader,
} from "../src/persistence/supabase-adapters.js";


const config = {
  url: "https://project.supabase.co",
  publishableKey: "sb_publishable_test_key",
  secretKey: "sb_secret_server_only_test_key",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...(Array.isArray(body)
        ? { "Content-Range": body.length ? `0-${body.length - 1}/${body.length}` : "*/0" }
        : {}),
    },
  });
}

test("Founder school provisioner sends only school name and type with a server-only key", async () => {
  let requestedUrl = "";
  let requestHeaders = new Headers();
  let requestBody: unknown = null;
  const provisioner = createFounderSchoolProvisioner({
    ...config,
    fetcher: async (input, init) => {
      requestedUrl = String(input);
      requestHeaders = new Headers(init?.headers);
      requestBody = init?.body ? JSON.parse(String(init.body)) : null;
      return jsonResponse({
        school_id: "a9000000-0000-4000-8000-000000000009",
        school_name: "Example School",
        status: "active",
        setup_required: true,
      });
    },
  });
  const result = await provisioner({
    actorAuthUserId: "a0000000-0000-4000-8000-000000000001",
    requestId: "a1000000-0000-4000-8000-000000000001",
    schoolName: "Example School",
    schoolType: "private",
  });
  assert.equal(new URL(requestedUrl).pathname, "/rest/v1/rpc/complete_school_onboarding_as_founder");
  assert.equal(requestHeaders.get("apikey"), config.secretKey);
  assert.equal(requestHeaders.get("authorization"), null);
  assert.deepEqual(requestBody, {
    p_actor_auth_user_id: "a0000000-0000-4000-8000-000000000001",
    p_request_id: "a1000000-0000-4000-8000-000000000001",
    p_school_name: "Example School",
    p_school_type: "private",
  });
  assert.deepEqual(result, {
    school_id: "a9000000-0000-4000-8000-000000000009",
    school_name: "Example School",
    status: "active",
    setup_required: true,
  });
});

test("Supabase authentication rejects a missing bearer token without network access", async () => {
  let calls = 0;
  const adapter = createSupabaseAuthenticationAdapter({
    ...config,
    fetcher: async () => {
      calls += 1;
      return jsonResponse({});
    },
  });
  const result = await adapter({ headers: {} } as never);
  assert.equal(result, null);
  assert.equal(calls, 0);
});

test("Supabase authentication verifies the access token and maps the Auth subject to an active app user", async () => {
  const requests: Array<{ url: string; authorization: string | null; apikey: string | null }> = [];
  const token = "valid.access.token.value";
  const adapter = createSupabaseAuthenticationAdapter({
    ...config,
    fetcher: async (input, init) => {
      const headers = new Headers(init?.headers);
      requests.push({
        url: String(input),
        authorization: headers.get("authorization"),
        apikey: headers.get("apikey"),
      });
      if (String(input).includes("/auth/v1/user")) {
        return jsonResponse({ id: "a0000000-0000-4000-8000-000000000001" });
      }
      return jsonResponse([{ id: "b0000000-0000-4000-8000-000000000002", status: "active" }]);
    },
  });

  const result = await adapter({
    headers: { authorization: `Bearer ${token}` },
  } as never);

  assert.deepEqual(result, {
    userId: "b0000000-0000-4000-8000-000000000002",
    authUserId: "a0000000-0000-4000-8000-000000000001",
    userStatus: "active",
    accessToken: token,
  });
  assert.equal(requests.length, 2);
  assert.ok(requests.every((request) => request.authorization === `Bearer ${token}`));
  assert.ok(requests.every((request) => request.apikey === config.publishableKey));
  assert.ok(requests[1].url.includes("auth_user_id=eq."));
});

test("Supabase authentication rejects valid Auth users without an active internal user mapping", async () => {
  const adapter = createSupabaseAuthenticationAdapter({
    ...config,
    fetcher: async (input) => String(input).includes("/auth/v1/user")
      ? jsonResponse({ id: "a0000000-0000-4000-8000-000000000001" })
      : jsonResponse([]),
  });
  const result = await adapter({
    headers: { authorization: "Bearer valid.access.token.value" },
  } as never);
  assert.equal(result, null);
});

test("Supabase tenant resolver requires one active membership and an active school", async () => {
  const requests: string[] = [];
  const resolver = createSupabaseTenantContextResolver({
    ...config,
    fetcher: async (input, init) => {
      requests.push(String(input));
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer valid.access.token.value");
      if (String(input).includes("/school_memberships?")) {
        return jsonResponse([{
          id: "c0000000-0000-4000-8000-000000000003",
          user_id: "b0000000-0000-4000-8000-000000000002",
          school_id: "d0000000-0000-4000-8000-000000000004",
          role: "school_admin",
          status: "active",
        }]);
      }
      if (String(input).includes("/rpc/get_my_school_permissions")) return jsonResponse(["school:read","students:read","academics:read"]);
      return jsonResponse([{ id: "d0000000-0000-4000-8000-000000000004", status: "active" }]);
    },
  });

  const result = await resolver({
    authenticatedUserId: "b0000000-0000-4000-8000-000000000002",
    requestedSchoolId: "d0000000-0000-4000-8000-000000000004",
    accessToken: "valid.access.token.value",
  });

  assert.deepEqual(result, {
    userId: "b0000000-0000-4000-8000-000000000002",
    schoolId: "d0000000-0000-4000-8000-000000000004",
    membershipId: "c0000000-0000-4000-8000-000000000003",
    role: "school_admin",
    permissions: ["school:read","students:read","academics:read"],
  });
  assert.equal(requests.length, 3);
  assert.ok(requests[2].includes("/rpc/get_my_school_permissions"));
});

test("Supabase tenant resolver denies missing or inactive membership and school records", async () => {
  const resolver = createSupabaseTenantContextResolver({
    ...config,
    fetcher: async (input) => String(input).includes("/school_memberships?")
      ? jsonResponse([{
          id: "c0000000-0000-4000-8000-000000000003",
          user_id: "b0000000-0000-4000-8000-000000000002",
          school_id: "d0000000-0000-4000-8000-000000000004",
          role: "school_admin",
          status: "active",
        }])
      : jsonResponse([{ id: "d0000000-0000-4000-8000-000000000004", status: "suspended" }]),
  });
  const result = await resolver({
    authenticatedUserId: "b0000000-0000-4000-8000-000000000002",
    requestedSchoolId: "d0000000-0000-4000-8000-000000000004",
    accessToken: "valid.access.token.value",
  });
  assert.equal(result, null);
});

test("Supabase school profile reader maps only the requested school's public profile fields", async () => {
  const reader = createSupabaseSchoolProfileReader({
    ...config,
    fetcher: async (input, init) => {
      assert.ok(String(input).includes("id=eq.d0000000-0000-4000-8000-000000000004"));
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer valid.access.token.value");
      return jsonResponse([{
        id: "d0000000-0000-4000-8000-000000000004",
        name: "Day Star Academy",
        slug: "day-star-academy",
        country_code: "MW",
        timezone: "Africa/Blantyre",
        status: "active",
        private_field: "must not leak",
      }]);
    },
  });
  const result = await reader({
    userId: "b0000000-0000-4000-8000-000000000002",
    schoolId: "d0000000-0000-4000-8000-000000000004",
    membershipId: "c0000000-0000-4000-8000-000000000003",
    role: "school_admin",
  }, "valid.access.token.value");

  assert.deepEqual(result, {
    id: "d0000000-0000-4000-8000-000000000004",
    name: "Day Star Academy",
    slug: "day-star-academy",
    countryCode: "MW",
    timezone: "Africa/Blantyre",
    status: "active",
  });
});


test("Supabase school-record reader uses a fixed table allowlist, tenant filter and bearer token", async () => {
  const requestUrls: URL[] = [];
  const reader = createSupabaseSchoolRecordsReader({
    ...config,
    fetcher: async (input, init) => {
      requestUrls.push(new URL(String(input)));
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer valid.access.token.value");
      assert.equal(new Headers(init?.headers).get("apikey"), config.publishableKey);
      return jsonResponse([{ id: "student-1", school_id: "d0000000-0000-4000-8000-000000000004" }]);
    },
  });
  const result = await reader({
    userId: "b0000000-0000-4000-8000-000000000002",
    schoolId: "d0000000-0000-4000-8000-000000000004",
    membershipId: "c0000000-0000-4000-8000-000000000003",
    role: "school_admin",
  }, "valid.access.token.value", "students", { limit: 25, offset: 50 });

  assert.deepEqual(result, [{ id: "student-1", school_id: "d0000000-0000-4000-8000-000000000004" }]);
  const requestUrl = requestUrls[0];
  assert.ok(requestUrl);
  assert.equal(requestUrl.pathname, "/rest/v1/students");
  assert.equal(requestUrl.searchParams.get("school_id"), "eq.d0000000-0000-4000-8000-000000000004");
  assert.equal(requestUrl.searchParams.get("limit"), "25");
  assert.equal(requestUrl.searchParams.get("offset"), "50");
  assert.equal(requestUrl.searchParams.get("select"), "id,school_id,student_id_number,admission_number,first_name,last_name,other_names,date_of_birth,admission_date,status,created_at,updated_at");
});

test("Supabase school-record reader rejects missing session tokens", async () => {
  let calls = 0;
  const reader = createSupabaseSchoolRecordsReader({
    ...config,
    fetcher: async () => {
      calls += 1;
      return jsonResponse([]);
    },
  });
  const result = await reader({
    userId: "b0000000-0000-4000-8000-000000000002",
    schoolId: "d0000000-0000-4000-8000-000000000004",
    membershipId: "c0000000-0000-4000-8000-000000000003",
    role: "school_admin",
  }, undefined, "students", { limit: 10, offset: 0 });
  assert.equal(result, null);
  assert.equal(calls, 0);
});


test("Supabase user-school reader lists only the caller's RLS-visible active memberships", async () => {
  const requestUrls: URL[] = [];
  const reader = createSupabaseUserSchoolsReader({
    ...config,
    fetcher: async (input, init) => {
      requestUrls.push(new URL(String(input)));
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("authorization"), "Bearer valid.access.token.value");
      assert.equal(headers.get("apikey"), config.publishableKey);
      return jsonResponse([{
        role: "school_admin",
        school: {
          id: "d0000000-0000-4000-8000-000000000004",
          name: "Day Star Academy",
          slug: "day-star-academy",
          school_id_number: "SCH-12345678",
          country_code: "MW",
          timezone: "Africa/Blantyre",
          status: "active",
        },
      }]);
    },
  });
  const result = await reader("b0000000-0000-4000-8000-000000000002", "valid.access.token.value");
  assert.deepEqual(result, [{
    id: "d0000000-0000-4000-8000-000000000004",
    name: "Day Star Academy",
    slug: "day-star-academy",
    schoolIdNumber: "SCH-12345678",
    role: "school_admin",
    countryCode: "MW",
    timezone: "Africa/Blantyre",
    status: "active",
  }]);
  const requestUrl = requestUrls[0];
  assert.ok(requestUrl);
  assert.equal(requestUrl.pathname, "/rest/v1/school_memberships");
  assert.equal(requestUrl.searchParams.get("user_id"), "eq.b0000000-0000-4000-8000-000000000002");
  assert.equal(requestUrl.searchParams.get("status"), "eq.active");
  assert.ok(requestUrl.searchParams.get("select")?.includes("school:schools!school_memberships_school_id_fkey"));
});

test("Supabase user-school reader rejects a missing access token without network access", async () => {
  let calls = 0;
  const reader = createSupabaseUserSchoolsReader({
    ...config,
    fetcher: async () => {
      calls += 1;
      return jsonResponse([]);
    },
  });
  const result = await reader("b0000000-0000-4000-8000-000000000002", undefined);
  assert.equal(result, null);
  assert.equal(calls, 0);
});


test("Supabase user school reader returns the public School ID", async () => {
  const reader = createSupabaseUserSchoolsReader({
    ...config,
    fetcher: async (input) => {
      const url = new URL(String(input));
      assert.ok(url.searchParams.get("select")?.includes("school_id_number"));
      return jsonResponse([{
        role: "school_owner",
        school: {
          id: "d0000000-0000-4000-8000-000000000004",
          name: "Day Star Academy",
          slug: "day-star-academy",
          school_id_number: "SCH-12345678",
          country_code: "MW",
          timezone: "Africa/Blantyre",
          status: "active",
        },
      }]);
    },
  });
  const result = await reader("b0000000-0000-4000-8000-000000000002", "valid.access.token.value");
  assert.deepEqual(result, [{
    id: "d0000000-0000-4000-8000-000000000004",
    name: "Day Star Academy",
    slug: "day-star-academy",
    schoolIdNumber: "SCH-12345678",
    role: "school_owner",
    countryCode: "MW",
    timezone: "Africa/Blantyre",
    status: "active",
  }]);
});


test("user school parsing requires a valid public School ID", () => {
  const valid = [{
    id: "d0000000-0000-4000-8000-000000000004",
    name: "Day Star Academy",
    slug: "day-star-academy",
    schoolIdNumber: "SCH-12345678",
    role: "school_owner",
    countryCode: "MW",
    timezone: "Africa/Blantyre",
    status: "active",
  }];
  assert.deepEqual(parseUserSchools(valid), valid);
  assert.equal(parseUserSchools([{ ...valid[0], schoolIdNumber: "INVALID" }]), null);
});

test("parent access-code issuer sends only the code hash through the caller's authenticated Supabase session", async () => {
  let sentBody: Record<string, unknown> | null = null;
  const issuer = createSupabaseParentAccessCodeIssuer({
    ...config,
    fetcher: async (_input, init) => {
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer staff.access.token.value");
      sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse("a0000000-0000-4000-8000-000000000001");
    },
  });
  const result = await issuer({
    schoolId: "d0000000-0000-4000-8000-000000000004",
    studentId: "e0000000-0000-4000-8000-000000000005",
    guardianId: "f0000000-0000-4000-8000-000000000006",
    codeHash: "a".repeat(64),
    accessToken: "staff.access.token.value",
  });
  assert.equal(result, "a0000000-0000-4000-8000-000000000001");
  assert.deepEqual(sentBody, {
    p_school_id: "d0000000-0000-4000-8000-000000000004",
    p_student_id: "e0000000-0000-4000-8000-000000000005",
    p_guardian_id: "f0000000-0000-4000-8000-000000000006",
    p_code_hash: "a".repeat(64),
  });
});

test("parent access-code revoker calls the school-scoped RPC and returns its boolean result", async () => {
  let sentBody: Record<string, unknown> | null = null;
  const revoker = createSupabaseParentAccessCodeRevoker({
    ...config,
    fetcher: async (_input, init) => {
      sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse(true);
    },
  });
  const result = await revoker({
    schoolId: "d0000000-0000-4000-8000-000000000004",
    codeId: "a0000000-0000-4000-8000-000000000001",
    accessToken: "staff.access.token.value",
  });
  assert.equal(result, true);
  assert.deepEqual(sentBody, {
    p_school_id: "d0000000-0000-4000-8000-000000000004",
    p_code_id: "a0000000-0000-4000-8000-000000000001",
  });
});



test("backend parent verifier sends hashes with the server-only secret key as its bearer credential", async () => {
  let sentBody: Record<string, unknown> | null = null;
  const verifier = createSupabaseParentAccessVerifier({
    ...config,
    fetcher: async (input, init) => {
      assert.equal(new URL(String(input)).pathname, "/rest/v1/rpc/verify_parent_access");
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("apikey"), config.secretKey);
      assert.equal(headers.get("authorization"), null);
      sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({ verified: false, limited: false });
    },
  });
  const result = await verifier({
    studentIdNumber: "STU-001",
    codeHash: "a".repeat(64),
    attemptKey: "b".repeat(64),
    sessionHash: "c".repeat(64),
  });
  assert.deepEqual(result, { verified: false, limited: false });
  assert.deepEqual(sentBody, {
    p_student_id_number: "STU-001",
    p_code_hash: "a".repeat(64),
    p_attempt_key: "b".repeat(64),
    p_session_hash: "c".repeat(64),
  });
});

test("parent session reader and revoker send only the session digest", async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetcher = async (input: string | URL, init?: RequestInit) => {
    assert.equal(new Headers(init?.headers).get("apikey"), config.secretKey);
    assert.equal(new Headers(init?.headers).get("authorization"), null);
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return jsonResponse(new URL(String(input)).pathname.endsWith("get_parent_portal_session")
      ? { student: { name: "Example Student" } } : true);
  };
  const reader = createSupabaseParentPortalSessionReader({ ...config, fetcher });
  const revoker = createSupabaseParentPortalSessionRevoker({ ...config, fetcher });
  assert.deepEqual(await reader("d".repeat(64)), { student: { name: "Example Student" } });
  assert.equal(await revoker("d".repeat(64)), true);
  assert.deepEqual(bodies, [
    { p_session_hash: "d".repeat(64) },
    { p_session_hash: "d".repeat(64) },
  ]);
});


test("parent verification adapters fail closed without a server-only Supabase secret key", async () => {
  let calls = 0;
  const noSecret = { url: config.url, publishableKey: config.publishableKey, fetcher: async () => {
    calls += 1;
    return jsonResponse({ verified: true });
  } };
  const verifier = createSupabaseParentAccessVerifier(noSecret);
  const reader = createSupabaseParentPortalSessionReader(noSecret);
  const revoker = createSupabaseParentPortalSessionRevoker(noSecret);
  assert.equal(await verifier({
    studentIdNumber: "STU-001",
    codeHash: "a".repeat(64),
    attemptKey: "b".repeat(64),
    sessionHash: "c".repeat(64),
  }), null);
  assert.equal(await reader("c".repeat(64)), null);
  assert.equal(await revoker("c".repeat(64)), false);
  assert.equal(calls, 0);
});


test("finance adapters use the authenticated staff token and school-scoped RPC arguments", async () => {
  const calls: Array<{ url: string; method: string; authorization: string | null; body: unknown }> = [];
  const fetcher = async (input: string | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("Authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    if (String(input).includes("create_fee_invoice_draft")) return jsonResponse({ invoice_id: "a5000000-0000-4000-8000-000000000005", invoice_number: "INV-2026-00000001" });
    if (String(input).includes("issue_fee_invoice")) return jsonResponse(true);
    if (String(input).includes("record_fee_payment")) return jsonResponse({ receipt_number: "EDU-2026-00000001" });
    return jsonResponse([]);
  };
  const creator = createSupabaseFinanceInvoiceDraftCreator({ ...config, fetcher });
  const issuer = createSupabaseFinanceInvoiceIssuer({ ...config, fetcher });
  const recorder = createSupabaseFinancePaymentRecorder({ ...config, fetcher });
  const schoolId = "a2000000-0000-4000-8000-000000000002";
  const studentId = "a3000000-0000-4000-8000-000000000003";
  const yearId = "a4000000-0000-4000-8000-000000000004";
  const invoiceId = "a5000000-0000-4000-8000-000000000005";
  const token = "verified.staff.access.token.value";

  const draft = await creator({
    schoolId, studentId, academicYearId: yearId, dueDate: "2026-12-31", notes: "Term fees",
    lines: [{ description: "Tuition", quantity: 1, unitAmount: 125000 }], accessToken: token,
  });
  assert.deepEqual(draft, { invoice_id: invoiceId, invoice_number: "INV-2026-00000001" });
  assert.equal(await issuer({ schoolId, invoiceId, accessToken: token }), true);
  assert.deepEqual(await recorder({
    schoolId, invoiceId, amount: 25000, paymentMethod: "cash", reference: "CASH-1",
    payerName: "Parent", paidAt: null, notes: "", accessToken: token,
  }), { receipt_number: "EDU-2026-00000001" });

  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.method === "POST"));
  assert.ok(calls.every(call => call.authorization === `Bearer ${token}`));
  assert.deepEqual(calls[0].body, {
    p_school_id: schoolId, p_student_id: studentId, p_academic_year_id: yearId,
    p_due_date: "2026-12-31", p_notes: "Term fees",
    p_lines: [{ description: "Tuition", quantity: 1, unitAmount: 125000, categoryId: null, feeStructureId: null }],
  });
  assert.deepEqual(calls[1].body, { p_school_id: schoolId, p_invoice_id: invoiceId });
  assert.deepEqual(calls[2].body, {
    p_school_id: schoolId, p_invoice_id: invoiceId, p_amount: 25000,
    p_payment_method: "cash", p_reference: "CASH-1", p_payer_name: "Parent",
    p_paid_at: null, p_notes: "",
  });
});

test("finance balance reader filters by the resolved school and pagination", async () => {
  let requestedUrl = "";
  let authorization = "";
  const reader = createSupabaseFinanceBalanceReader({
    ...config,
    fetcher: async (input, init) => {
      requestedUrl = String(input);
      authorization = new Headers(init?.headers).get("Authorization") ?? "";
      return jsonResponse([{ invoice_id: "invoice-a", outstanding_balance: 100 }]);
    },
  });
  const result = await reader({
    schoolId: "a2000000-0000-4000-8000-000000000002",
    limit: 25, offset: 50, accessToken: "verified.staff.access.token.value",
  });
  const url = new URL(requestedUrl);
  assert.equal(url.pathname, "/rest/v1/student_invoice_balances");
  assert.equal(url.searchParams.get("school_id"), "eq.a2000000-0000-4000-8000-000000000002");
  assert.equal(url.searchParams.get("status"), "eq.issued");
  assert.equal(url.searchParams.get("limit"), "25");
  assert.equal(url.searchParams.get("offset"), "50");
  assert.equal(authorization, "Bearer verified.staff.access.token.value");
  assert.deepEqual(result, [{ invoice_id: "invoice-a", outstanding_balance: 100 }]);
});


test("finance catalog adapter reads both school-scoped fee collections with the staff token", async () => {
  const urls: string[] = [];
  const reader = createSupabaseFinanceCatalogReader({
    ...config,
    fetcher: async (input, init) => {
      urls.push(String(input));
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer verified.staff.access.token.value");
      return String(input).includes("fee_categories")
        ? jsonResponse([{ id: "category-a", code: "TUITION" }])
        : jsonResponse([{ id: "structure-a", amount: 50000, currency_code: "MWK" }]);
    },
  });
  const result = await reader({
    schoolId: "a2000000-0000-4000-8000-000000000002",
    accessToken: "verified.staff.access.token.value",
  });
  assert.equal(result?.categories.length, 1);
  assert.equal(result?.structures.length, 1);
  assert.ok(urls.some(url => url.includes("/rest/v1/fee_categories?") && url.includes("school_id=eq.")));
  assert.ok(urls.some(url => url.includes("/rest/v1/fee_structures?") && url.includes("school_id=eq.")));
});

test("fee setup adapters call the audited category and structure RPCs", async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  const fetcher = async (input: string | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : null });
    return jsonResponse({ category_id: "category-a", structure_id: "structure-a" });
  };
  const categoryCreator = createSupabaseFinanceCategoryCreator({ ...config, fetcher });
  const structureCreator = createSupabaseFinanceStructureCreator({ ...config, fetcher });
  await categoryCreator({
    schoolId: "a2000000-0000-4000-8000-000000000002",
    code: "TUITION", name: "Tuition", description: "School fees",
    accessToken: "verified.staff.access.token.value",
  });
  await structureCreator({
    schoolId: "a2000000-0000-4000-8000-000000000002",
    academicYearId: "a4000000-0000-4000-8000-000000000004",
    classId: null,
    categoryId: "a7100000-0000-4000-8000-000000000007",
    name: "Annual tuition", amount: 50000, dueDate: null, isMandatory: true,
    accessToken: "verified.staff.access.token.value",
  });
  assert.deepEqual(calls.map(call => call.url.split("/").at(-1)), [
    "create_fee_category", "create_fee_structure",
  ]);
  assert.deepEqual(calls[0].body, {
    p_school_id: "a2000000-0000-4000-8000-000000000002",
    p_code: "TUITION", p_name: "Tuition", p_description: "School fees",
  });
  assert.deepEqual(calls[1].body, {
    p_school_id: "a2000000-0000-4000-8000-000000000002",
    p_academic_year_id: "a4000000-0000-4000-8000-000000000004",
    p_class_id: null, p_category_id: "a7100000-0000-4000-8000-000000000007",
    p_name: "Annual tuition", p_amount: 50000, p_due_date: null, p_is_mandatory: true,
  });
});


test("Founder oversight readers use the server-only key and pass bounded RPC arguments", async () => {
  const calls: Array<{ url: string; headers: Headers; body: unknown }> = [];
  const fetcher = async (input: string | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    return jsonResponse({ ok: true });
  };
  const overview = createPlatformControlCentreOverviewReader({ ...config, fetcher });
  const users = createPlatformUserDirectoryReader({ ...config, fetcher });
  const audit = createPlatformAuditEventsReader({ ...config, fetcher });
  const actorAuthUserId = "a0000000-0000-4000-8000-000000000001";
  await overview({ actorAuthUserId });
  await users({ actorAuthUserId, search: "example", limit: 25, offset: 50 });
  await audit({
    actorAuthUserId, search: "student.created",
    schoolId: "a2000000-0000-4000-8000-000000000002", limit: 20, offset: 40,
  });

  assert.deepEqual(calls.map(call => new URL(call.url).pathname), [
    "/rest/v1/rpc/platform_admin_control_centre_overview",
    "/rest/v1/rpc/platform_admin_list_users",
    "/rest/v1/rpc/platform_admin_list_audit_events",
  ]);
  assert.ok(calls.every(call => call.headers.get("apikey") === config.secretKey));
  assert.ok(calls.every(call => call.headers.get("content-type") === "application/json"));
  assert.deepEqual(calls.map(call => call.body), [
    { p_actor_auth_user_id: actorAuthUserId },
    { p_actor_auth_user_id: actorAuthUserId, p_search: "example", p_limit: 25, p_offset: 50 },
    {
      p_actor_auth_user_id: actorAuthUserId, p_search: "student.created",
      p_school_id: "a2000000-0000-4000-8000-000000000002", p_limit: 20, p_offset: 40,
    },
  ]);
});

test("Founder oversight readers reject malformed actor IDs before making a request", async () => {
  let requests = 0;
  const reader = createPlatformControlCentreOverviewReader({
    ...config,
    fetcher: async () => { requests += 1; return jsonResponse({}); },
  });
  await assert.rejects(reader({ actorAuthUserId: "not-a-uuid" }), /Founder authorization required/);
  assert.equal(requests, 0);
});

test("Founder oversight readers preserve authorization denial without exposing upstream details", async () => {
  const reader = createPlatformUserDirectoryReader({
    ...config,
    fetcher: async () => jsonResponse({ message: "sensitive upstream detail" }, 403),
  });
  await assert.rejects(
    reader({
      actorAuthUserId: "a0000000-0000-4000-8000-000000000001",
      limit: 50, offset: 0,
    }),
    (error: unknown) => error instanceof Error
      && error.message === "Founder authorization was denied."
      && (error as Error & { statusCode?: number }).statusCode === 403,
  );
});


test("TumaSend dispatcher claims opted-in recipients, normalizes Malawi numbers and records the provider batch", async () => {
  const requests: Array<{ url: string; headers: Headers; body: string }> = [];
  const dispatcher = createTumaSendSchoolNoticeSmsDispatcher({
    ...config,
    fetcher: async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === "string" ? init.body : "";
      requests.push({ url, headers, body });
      if (url.includes("claim_school_notice_sms_recipients")) {
        return jsonResponse([{
          delivery_id: "11111111-1111-4111-8111-111111111111",
          guardian_id: "22222222-2222-4222-8222-222222222222",
          phone: "0991 234 567",
          notice_title: "School opens",
        }]);
      }
      if (url.includes("/api/v1/send/sms")) {
        return jsonResponse({ success: true, batch_id: "batch-test-123", queued: 1 }, 201);
      }
      if (url.includes("record_school_notice_sms_batch")) return jsonResponse(1);
      throw new Error("Unexpected request");
    },
  }, "ts_test_example_key_123456", "EDUMANAGER");

  const result = await dispatcher({
    schoolId: "33333333-3333-4333-8333-333333333333",
    noticeId: "44444444-4444-4444-8444-444444444444",
    accessToken: "a".repeat(40),
  });

  assert.deepEqual(result, { queued: 1, failed: 0, batches: 1 });
  const providerRequest = requests.find(item => item.url.includes("/api/v1/send/sms"));
  assert.ok(providerRequest);
  assert.equal(providerRequest.headers.get("x-api-key"), "ts_test_example_key_123456");
  assert.deepEqual(JSON.parse(providerRequest.body), {
    from: "EDUMANAGER",
    recipients: ["+265991234567"],
    message: "EduManager: School opens - Parent Portal",
  });
  const recordRequest = requests.find(item => item.url.includes("record_school_notice_sms_batch"));
  assert.ok(recordRequest);
  assert.equal(JSON.parse(recordRequest.body).p_batch_id, "batch-test-123");
});

test("TumaSend dispatcher leaves uncertain provider timeouts queued rather than risking duplicate sends", async () => {
  let recordCalls = 0;
  const dispatcher = createTumaSendSchoolNoticeSmsDispatcher({
    ...config,
    fetcher: async (input) => {
      const url = String(input);
      if (url.includes("claim_school_notice_sms_recipients")) {
        return jsonResponse([{
          delivery_id: "11111111-1111-4111-8111-111111111111",
          guardian_id: "22222222-2222-4222-8222-222222222222",
          phone: "+265991234567",
          notice_title: "School opens",
          notice_body: "School reopens on Monday.",
        }]);
      }
      if (url.includes("/api/v1/send/sms")) throw new Error("network timeout");
      if (url.includes("record_school_notice_sms_batch")) recordCalls++;
      return jsonResponse(1);
    },
  }, "ts_test_example_key_123456", "EDUMANAGER");

  await assert.rejects(dispatcher({
    schoolId: "33333333-3333-4333-8333-333333333333",
    noticeId: "44444444-4444-4444-8444-444444444444",
    accessToken: "a".repeat(40),
  }), /Check the TumaSend dashboard before retrying/);
  assert.equal(recordCalls, 0);
});


test("expense adapters keep supplier and expense records scoped to the authenticated school", async () => {
  const calls: Array<{ url: string; method: string; authorization: string | null; body: unknown }> = [];
  const fetcher = async (input: string | URL, init?: RequestInit) => {
    calls.push({
      url: String(input), method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("Authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    if (String(input).includes("school_finance_suppliers?")) return jsonResponse([{ id: "a3000000-0000-4000-8000-000000000003", supplier_name: "Stationery" }]);
    if (String(input).includes("school_finance_expenses?")) return jsonResponse([]);
    if (String(input).includes("school_chart_of_accounts?")) return jsonResponse([
      { id: "a4000000-0000-4000-8000-000000000004", account_type: "expense", system_key: "utilities" },
      { id: "a5000000-0000-4000-8000-000000000005", account_type: "asset", system_key: "cash_on_hand" },
      { id: "a6000000-0000-4000-8000-000000000006", account_type: "asset", system_key: "student_fee_receivables" },
    ]);
    if (String(input).includes("create_school_finance_supplier")) return jsonResponse({ id: "a3000000-0000-4000-8000-000000000003", supplierName: "Stationery" });
    if (String(input).includes("create_school_finance_expense")) return jsonResponse({ id: "a7000000-0000-4000-8000-000000000007", status: "pending_approval" });
    if (String(input).includes("review_school_finance_expense")) return jsonResponse({ id: "a7000000-0000-4000-8000-000000000007", status: "approved" });
    if (String(input).includes("pay_school_finance_expense")) return jsonResponse({ id: "a7000000-0000-4000-8000-000000000007", status: "paid" });
    return jsonResponse([]);
  };
  const schoolId = "a2000000-0000-4000-8000-000000000002";
  const supplierId = "a3000000-0000-4000-8000-000000000003";
  const expenseId = "a7000000-0000-4000-8000-000000000007";
  const expenseAccountId = "a4000000-0000-4000-8000-000000000004";
  const paymentAccountId = "a5000000-0000-4000-8000-000000000005";
  const token = "verified.staff.access.token.value";
  const reader = createSupabaseFinanceExpenseWorkspaceReader({ ...config, fetcher });
  const supplierCreator = createSupabaseFinanceSupplierCreator({ ...config, fetcher });
  const expenseCreator = createSupabaseFinanceExpenseCreator({ ...config, fetcher });
  const reviewer = createSupabaseFinanceExpenseReviewer({ ...config, fetcher });
  const payer = createSupabaseFinanceExpensePayer({ ...config, fetcher });

  const workspace = await reader({ schoolId, accessToken: token });
  assert.equal(workspace?.suppliers.length, 1);
  assert.equal(workspace?.expenseAccounts.length, 1);
  assert.equal(workspace?.paymentAccounts.length, 1);
  assert.equal(await supplierCreator({
    schoolId, supplierName: "Stationery", contactName: "", email: "", phone: "", taxReference: "", notes: "", accessToken: token,
  }) !== null, true);
  assert.ok(await expenseCreator({
    schoolId, supplierId, description: "Monthly electricity", expenseDate: "2026-12-26", dueDate: null,
    amount: 1000, currencyCode: "MWK", expenseAccountId, costCentreId: null, reference: "", notes: "", accessToken: token,
  }));
  assert.ok(await reviewer({ schoolId, expenseId, decision: "approve", reason: "", accessToken: token }));
  assert.ok(await payer({
    schoolId, expenseId, paymentAccountId, paymentMethod: "cash", paidAt: "2026-12-26",
    paymentReference: "", accessToken: token,
  }));
  assert.ok(calls.every(call => call.authorization === `Bearer ${token}`));
  const supplierQuery = new URL(calls[0].url);
  assert.equal(supplierQuery.searchParams.get("school_id"), `eq.${schoolId}`);
  assert.equal(calls.find(call => call.url.includes("create_school_finance_expense"))?.body && (calls.find(call => call.url.includes("create_school_finance_expense"))?.body as Record<string, unknown>).p_school_id, schoolId);
});


test("income adapters filter school records and post using the authenticated finance token", async () => {
  const calls: Array<{ url: string; authorization: string | null; body: unknown }> = [];
  const fetcher = async (input: string | URL, init?: RequestInit) => {
    calls.push({ url: String(input), authorization: new Headers(init?.headers).get("Authorization"), body: init?.body ? JSON.parse(String(init.body)) : null });
    if (String(input).includes("school_finance_income_records?")) return jsonResponse([]);
    if (String(input).includes("school_chart_of_accounts?")) return jsonResponse([
      { id: "a4000000-0000-4000-8000-000000000004", account_type: "income", system_key: "grants_donations" },
      { id: "a5000000-0000-4000-8000-000000000005", account_type: "asset", system_key: "bank_accounts" },
      { id: "a6000000-0000-4000-8000-000000000006", account_type: "asset", system_key: "student_fee_receivables" },
    ]);
    return jsonResponse({ id: "a7000000-0000-4000-8000-000000000007", status: "posted" });
  };
  const schoolId = "a2000000-0000-4000-8000-000000000002";
  const token = "verified.staff.access.token.value";
  const reader = createSupabaseFinanceIncomeWorkspaceReader({ ...config, fetcher });
  const recorder = createSupabaseFinanceIncomeRecorder({ ...config, fetcher });
  const workspace = await reader({ schoolId, accessToken: token });
  assert.equal(workspace?.incomeAccounts.length, 1);
  assert.equal(workspace?.depositAccounts.length, 1);
  assert.ok(await recorder({
    schoolId, incomeSource: "grant", description: "Education grant", incomeDate: "2026-12-26",
    amount: 25000, currencyCode: "MWK", incomeAccountId: "a4000000-0000-4000-8000-000000000004",
    depositAccountId: "a5000000-0000-4000-8000-000000000005", paymentMethod: "bank_transfer",
    reference: "GRANT-1", notes: "", accessToken: token,
  }));
  assert.ok(calls.every(call => call.authorization === `Bearer ${token}`));
  const query = new URL(calls[0].url);
  assert.equal(query.searchParams.get("school_id"), `eq.${schoolId}`);
  const rpc = calls.find(call => call.url.includes("record_school_finance_income"));
  assert.equal((rpc?.body as Record<string, unknown>).p_school_id, schoolId);
  assert.equal((rpc?.body as Record<string, unknown>).p_income_source, "grant");
});


test("reconciliation workspace paginates statement lines, sessions and audit events beyond one API page", async () => {
  const schoolId = "a2000000-0000-4000-8000-000000000002";
  const accountId = "a3000000-0000-4000-8000-000000000003";
  const periodId = "a4000000-0000-4000-8000-000000000004";
  const reconciliationId = "a5000000-0000-4000-8000-000000000005";
  const token = "verified.staff.access.token.value";
  const statementRows = Array.from({ length: 501 }, (_, index) => ({
    id: `a${String(index + 1).padStart(7, "0")}-0000-4000-8000-000000000006`,
    line_number: index + 1,
  }));
  const sessionRows = Array.from({ length: 501 }, (_, index) => ({
    id: index === 0 ? reconciliationId : `b${String(index + 1).padStart(7, "0")}-0000-4000-8000-000000000006`,
    account_id: accountId, statement_start: "2030-01-01", statement_end: `2030-12-${String(31 - (index % 28)).padStart(2, "0")}`,
    opening_balance: 0, closing_balance: 0, currency_code: "MWK", status: "in_progress",
  }));
  const eventRows = Array.from({ length: 501 }, (_, index) => ({
    id: `c${String(index + 1).padStart(7, "0")}-0000-4000-8000-000000000006`,
    event_type: "line_added", created_at: new Date(Date.UTC(2030, 0, 31 - Math.floor(index / 20), 12, 0, index % 60)).toISOString(),
    details: {}, actor_user_id: "a9000000-0000-4000-8000-000000000009",
  }));
  const requested: Record<string, string[]> = { sessions: [], events: [], lines: [] };
  const paged = (rows: unknown[], init?: RequestInit) => {
    const range = new Headers(init?.headers).get("Range") ?? "0-499";
    const [startText, endText] = range.split("-");
    const start = Number(startText), end = Math.min(Number(endText), rows.length - 1);
    const page = rows.slice(start, end + 1);
    return new Response(JSON.stringify(page), { status: 200, headers: {
      "Content-Type": "application/json",
      "Content-Range": page.length ? `${start}-${end}/${rows.length}` : `*/${rows.length}`,
    }});
  };
  const fetcher = async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/school_chart_of_accounts")) return jsonResponse([{ id: accountId }]);
    if (url.pathname.endsWith("/school_financial_periods")) return jsonResponse([{ id: periodId }]);
    if (url.pathname.endsWith("/school_finance_reconciliations")) {
      requested.sessions.push(new Headers(init?.headers).get("Range") ?? "");
      return paged(sessionRows, init);
    }
    if (url.pathname.endsWith("/school_finance_reconciliation_events")) {
      requested.events.push(new Headers(init?.headers).get("Range") ?? "");
      return paged(eventRows, init);
    }
    if (url.pathname.endsWith("/school_finance_journal_entries")) return jsonResponse([]);
    if (url.pathname.endsWith("/school_finance_reconciliation_lines") && url.searchParams.get("select") === "matched_journal_line_id") return jsonResponse([]);
    if (url.pathname.endsWith("/school_finance_reconciliation_lines")) {
      requested.lines.push(new Headers(init?.headers).get("Range") ?? "");
      return paged(statementRows, init);
    }
    throw new Error(`Unexpected reconciliation request: ${url.pathname}`);
  };
  const reader = createSupabaseFinanceReconciliationWorkspaceReader({ ...config, fetcher });
  const workspace = await reader({ schoolId, reconciliationId, accessToken: token });
  assert.equal(workspace?.reconciliations.length, 501);
  assert.equal(workspace?.events.length, 501);
  assert.equal(workspace?.lines.length, 501);
  assert.deepEqual(requested.sessions, ["0-499", "500-999"]);
  assert.deepEqual(requested.events, ["0-499", "500-999"]);
  assert.deepEqual(requested.lines, ["0-499", "500-999"]);
});

test("reconciliation adapters load school-scoped statement and ledger data and call scoped RPCs", async () => {
  const calls: Array<{ url: string; authorization: string | null; body: unknown }> = [];
  const schoolId = "a2000000-0000-4000-8000-000000000002";
  const accountId = "a3000000-0000-4000-8000-000000000003";
  const periodId = "a4000000-0000-4000-8000-000000000004";
  const reconciliationId = "a5000000-0000-4000-8000-000000000005";
  const lineId = "a6000000-0000-4000-8000-000000000006";
  const journalEntryId = "a7000000-0000-4000-8000-000000000007";
  const journalLineId = "a8000000-0000-4000-8000-000000000008";
  const token = "verified.staff.access.token.value";
  const fetcher = async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, authorization: new Headers(init?.headers).get("Authorization"), body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.includes("school_chart_of_accounts?")) return jsonResponse([{ id: accountId, account_code: "1010", account_name: "Bank", system_key: "bank_accounts" }]);
    if (url.includes("school_financial_periods?")) return jsonResponse([{ id: periodId, name: "2030", period_start: "2030-01-01", period_end: "2030-12-31", status: "open" }]);
    if (url.includes("school_finance_reconciliations?")) return jsonResponse([{ id: reconciliationId, account_id: accountId, financial_period_id: periodId, statement_start: "2030-01-01", statement_end: "2030-12-31", opening_balance: 1000, closing_balance: 1500, currency_code: "MWK", status: "in_progress" }]);
    if (url.includes("school_finance_reconciliation_lines?")) return jsonResponse([{ id: lineId, matched_journal_line_id: journalLineId }]);
    if (url.includes("school_finance_reconciliation_events?")) return jsonResponse([]);
    if (url.includes("school_finance_journal_entries?")) return jsonResponse([{ id: journalEntryId, entry_number: "JRN-1", entry_date: "2030-01-10", description: "Deposit", source_type: "manual" }]);
    if (url.includes("school_finance_journal_lines?")) return jsonResponse([{ id: journalLineId, journal_entry_id: journalEntryId, debit: 500, credit: 0 }]);
    return jsonResponse({ id: reconciliationId, matched: true });
  };
  const reader = createSupabaseFinanceReconciliationWorkspaceReader({ ...config, fetcher });
  const workspace = await reader({ schoolId, reconciliationId, accessToken: token });
  assert.equal(workspace?.accounts.length, 1);
  assert.equal(workspace?.lines.length, 1);
  assert.deepEqual(workspace?.matchedLedgerLineIds, [journalLineId]);
  assert.equal(workspace?.ledgerEntries.length, 1);
  assert.equal(workspace?.ledgerLines.length, 1);
  assert.ok(calls.every(call => call.authorization === `Bearer ${token}`));
  assert.ok(calls.some(call => call.url.includes(`school_id=eq.${schoolId}`)));

  const actions = createSupabaseFinanceReconciliationActions({ ...config, fetcher });
  await actions.create({
    schoolId, accountId, periodId, statementStart: "2030-01-01", statementEnd: "2030-12-31",
    openingBalance: 1000, closingBalance: 1500, currencyCode: "MWK", sourceType: "manual", sourceName: "Bank",
    accessToken: token,
  });
  await actions.addLine({
    schoolId, reconciliationId, transactionDate: "2030-01-10", description: "Deposit",
    signedAmount: 500, externalReference: "BANK-1", accessToken: token,
  });
  await actions.importLines({
    schoolId, reconciliationId, lines: [
      { transactionDate: "2030-01-11", description: "Second deposit", signedAmount: 250, externalReference: "BANK-2" },
    ], sourceName: "bank.csv", accessToken: token,
  });
  await actions.match({ schoolId, reconciliationId, lineId, journalLineId, accessToken: token });
  await actions.ignore({ schoolId, reconciliationId, lineId, reason: "Duplicate statement row", accessToken: token });
  const createRpc = calls.find(call => call.url.includes("create_school_finance_reconciliation"));
  const matchRpc = calls.find(call => call.url.includes("match_school_finance_reconciliation_line"));
  const importRpc = calls.find(call => call.url.includes("import_school_finance_reconciliation_lines"));
  assert.equal((createRpc?.body as Record<string, unknown>).p_school_id, schoolId);
  assert.equal((matchRpc?.body as Record<string, unknown>).p_journal_line_id, journalLineId);
  assert.equal((importRpc?.body as Record<string, unknown>).p_reconciliation_id, reconciliationId);
  assert.equal((importRpc?.body as Record<string, unknown>).p_source_name, "bank.csv");
  assert.equal(((importRpc?.body as Record<string, unknown>).p_lines as unknown[]).length, 1);
});


test("student account payment recorder preserves safe Supabase error metadata", async () => {
  const recorder = createSupabaseFinanceAccountPaymentRecorder({
    ...config,
    fetcher: async () => jsonResponse({
      code: "P0001",
      message: "Create an open financial period covering the payment date before recording it",
      details: null,
      hint: null,
    }, 400),
  });
  await assert.rejects(
    recorder({
      schoolId: "d0000000-0000-4000-8000-000000000004",
      studentId: "e0000000-0000-4000-8000-000000000005",
      academicYearId: "f0000000-0000-4000-8000-000000000006",
      amount: 1000,
      paymentMethod: "cash",
      reference: "",
      payerName: "",
      paidAt: null,
      notes: "",
      accessToken: "valid.access.token.value",
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "Supabase data request failed.");
      assert.equal((error as Error & { statusCode?: number }).statusCode, 400);
      assert.equal((error as Error & { supabaseCode?: string }).supabaseCode, "P0001");
      assert.equal((error as Error & { supabaseMessage?: string }).supabaseMessage,
        "Create an open financial period covering the payment date before recording it");
      return true;
    },
  );
});
