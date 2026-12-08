import assert from "node:assert/strict";
import test from "node:test";
import {
  createSupabaseAuthenticationAdapter,
  createSupabaseSchoolProfileReader,
  createSupabaseSchoolRecordsReader,
  createSupabaseUserSchoolsReader,
  createSupabaseTenantContextResolver,
} from "../src/persistence/supabase-adapters.js";
import { parseUserSchools } from "../src/domain/user-schools.js";
import {
  createSupabaseParentAccessCodeIssuer,
  createSupabaseParentAccessCodeRevoker,
  createSupabaseParentAccessVerifier,
  createSupabaseParentPortalSessionReader,
  createSupabaseParentPortalSessionRevoker,
} from "../src/persistence/supabase-adapters.js";


const config = {
  url: "https://project.supabase.co",
  publishableKey: "sb_publishable_test_key",
  secretKey: "sb_secret_server_only_test_key",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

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
          school_number: "001",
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
    schoolNumber: "001",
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


test("Supabase user school reader returns the permanent school number", async () => {
  const reader = createSupabaseUserSchoolsReader({
    ...config,
    fetcher: async (input) => {
      const url = new URL(String(input));
      assert.ok(url.searchParams.get("select")?.includes("school_number"));
      return jsonResponse([{
        role: "school_owner",
        school: {
          id: "d0000000-0000-4000-8000-000000000004",
          name: "Day Star Academy",
          slug: "day-star-academy",
          school_number: "001",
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
    schoolNumber: "001",
    role: "school_owner",
    countryCode: "MW",
    timezone: "Africa/Blantyre",
    status: "active",
  }]);
});


test("user school parsing requires the permanent numeric school number", () => {
  const valid = [{
    id: "d0000000-0000-4000-8000-000000000004",
    name: "Day Star Academy",
    slug: "day-star-academy",
    schoolNumber: "001",
    role: "school_owner",
    countryCode: "MW",
    timezone: "Africa/Blantyre",
    status: "active",
  }];
  assert.deepEqual(parseUserSchools(valid), valid);
  assert.equal(parseUserSchools([{ ...valid[0], schoolNumber: "ABC" }]), null);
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
      assert.equal(headers.get("authorization"), `Bearer ${config.secretKey}`);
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
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${config.secretKey}`);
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
