import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/app.js";
import type { SchoolRecordsReader } from "../src/domain/school-records.js";

const config = {
  port: 4000,
  host: "127.0.0.1",
  webOrigins: ["http://localhost:5173"],
  trustedProxies: [],
};
const schoolId = "a0000000-0000-4000-8000-000000000001";
const accessToken = "valid.access.token.value";

function dependencies(role = "school_admin", reader?: SchoolRecordsReader, permissions?: string[]) {
  return {
    authenticateRequest: async () => ({
      userId: "b0000000-0000-4000-8000-000000000002",
      userStatus: "active" as const,
      accessToken,
    }),
    checkSchoolEntitlement: async () => ({ allowed: true, enforcementEnabled: false, reason: "test_default" }),
    resolveTenantContext: async (input: { authenticatedUserId: string; requestedSchoolId: string }) => ({
      userId: input.authenticatedUserId,
      schoolId: input.requestedSchoolId,
      membershipId: "c0000000-0000-4000-8000-000000000003",
      role,
      ...(permissions ? { permissions } : {}),
    }),
    ...(reader ? { readSchoolRecords: reader } : {}),
  };
}

test("school-record route returns paginated rows through the authenticated tenant context", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, dependencies("school_admin", async (...args) => {
    calls.push(args);
    return [{ id: "student-1", admission_number: "DSA-001" }];
  }));
  try {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/schools/${schoolId}/records/students?limit=10&offset=20`,
    });
    assert.equal(response.statusCode, 200, JSON.stringify(response.json()));
    assert.deepEqual(response.json(), {
      data: [{ id: "student-1", admission_number: "DSA-001" }],
      pagination: { limit: 10, offset: 20 },
    });
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(calls, [[
      {
        userId: "b0000000-0000-4000-8000-000000000002",
        schoolId,
        membershipId: "c0000000-0000-4000-8000-000000000003",
        role: "school_admin",
      },
      accessToken,
      "students",
      { limit: 10, offset: 20 },
    ]]);
  } finally {
    await app.close();
  }
});

test("school-record route denies teacher, student and guardian roles before persistence", async () => {
  for (const role of ["teacher", "student", "guardian"]) {
    let readerCalls = 0;
    const app = buildApp(config, false, dependencies(role, async () => {
      readerCalls += 1;
      return [];
    }));
    try {
      const response = await app.inject({
        method: "GET",
        url: `/api/v1/schools/${schoolId}/records/students`,
      });
      assert.equal(response.statusCode, 403);
      assert.equal(readerCalls, 0);
    } finally {
      await app.close();
    }
  }
});

test("school-record route honours the effective profile permissions", async () => {
  let readerCalls = 0;
  const restricted = buildApp(config, false, dependencies("school_admin", async () => { readerCalls += 1; return []; }, ["school:read"]));
  try {
    const response = await restricted.inject({ method: "GET", url: `/api/v1/schools/${schoolId}/records/students` });
    assert.equal(response.statusCode, 403);
    assert.equal(readerCalls, 0);
  } finally { await restricted.close(); }

  const teacher = buildApp(config, false, dependencies("teacher", async () => [], ["school:read","academics:read"]));
  try {
    const response = await teacher.inject({ method: "GET", url: `/api/v1/schools/${schoolId}/records/students` });
    assert.equal(response.statusCode, 200, JSON.stringify(response.json()));
  } finally { await teacher.close(); }
});

test("school-record route rejects unsupported resources and invalid pagination", async () => {
  const app = buildApp(config, false, dependencies("school_admin", async () => []));
  try {
    const unsupported = await app.inject({
      method: "GET",
      url: `/api/v1/schools/${schoolId}/records/secret-table`,
    });
    assert.equal(unsupported.statusCode, 404);

    for (const query of ["?limit=0", "?limit=101", "?offset=-1", "?offset=1000001", "?limit=abc"]) {
      const response = await app.inject({
        method: "GET",
        url: `/api/v1/schools/${schoolId}/records/students${query}`,
      });
      assert.equal(response.statusCode, 400, query);
    }
  } finally {
    await app.close();
  }
});

test("school-record route fails closed when its reader is missing or returns an invalid result", async () => {
  const missingReader = buildApp(config, false, dependencies());
  try {
    const response = await missingReader.inject({
      method: "GET",
      url: `/api/v1/schools/${schoolId}/records/students`,
    });
    assert.equal(response.statusCode, 503);
  } finally {
    await missingReader.close();
  }

  const invalidReader = buildApp(config, false, dependencies("school_admin", async () => null));
  try {
    const response = await invalidReader.inject({
      method: "GET",
      url: `/api/v1/schools/${schoolId}/records/students`,
    });
    assert.equal(response.statusCode, 503);
  } finally {
    await invalidReader.close();
  }
});

test("school-record route normalizes persistence failures without leaking details", async () => {
  const app = buildApp(config, false, dependencies("school_admin", async () => {
    throw new Error("private database query detail");
  }));
  try {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/schools/${schoolId}/records/students`,
    });
    assert.equal(response.statusCode, 503);
    assert.equal(JSON.stringify(response.json()).includes("private database query detail"), false);
  } finally {
    await app.close();
  }
});
