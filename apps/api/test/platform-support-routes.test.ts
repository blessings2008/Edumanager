import assert from "node:assert/strict";
import test from "node:test";
import { buildApp, type ApiDependencies } from "../src/app.js";

const config = { port: 4000, host: "127.0.0.1", webOrigins: ["http://localhost:5173"], trustedProxies: [] };
const userId = "10000000-0000-4000-8000-000000000001";
const authUserId = "20000000-0000-4000-8000-000000000001";
const schoolId = "30000000-0000-4000-8000-000000000001";
const ticketId = "40000000-0000-4000-8000-000000000001";
const ticket = { id: ticketId, ticketNumber: "EDU-000001", schoolId, schoolName: "Example School", status: "new", priority: "normal" };

function founder(overrides: Partial<ApiDependencies> = {}): ApiDependencies {
  return { authenticateRequest: async () => ({ userId, authUserId, userStatus: "active" }), ...overrides };
}

test("Founder support ticket list forwards bounded filters and verified Auth identity", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, founder({ listPlatformSupportTickets: async input => { calls.push(input); return [ticket]; } }));
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/platform/support-tickets?search=attendance&status=investigating&priority=high&limit=25&offset=10" });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(response.json().data, [ticket]);
    assert.deepEqual(calls, [{ actorAuthUserId: authUserId, search: "attendance", status: "investigating", priority: "high", limit: 25, offset: 10 }]);
  } finally { await app.close(); }
});

test("Founder support ticket list rejects invalid filters before reading", async () => {
  let called = false;
  const app = buildApp(config, false, founder({ listPlatformSupportTickets: async () => { called = true; return []; } }));
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/platform/support-tickets?status=anything" });
    assert.equal(response.statusCode, 400);
    assert.equal(called, false);
  } finally { await app.close(); }
});

test("support ticket creation validates the school and records the authenticated Founder", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, founder({ createPlatformSupportTicket: async input => { calls.push(input); return { id: ticketId, ticketNumber: "EDU-000001" }; } }));
  try {
    const response = await app.inject({ method: "POST", url: "/api/v1/platform/support-tickets", payload: {
      schoolId, reporterName: "Jane Admin", reporterEmail: "jane@example.mw", category: "technical",
      priority: "high", title: "Attendance list is blank", description: "Teachers cannot see any students in today's attendance register.",
    } });
    assert.equal(response.statusCode, 201);
    assert.deepEqual(calls, [{ actorAuthUserId: authUserId, schoolId, reporterName: "Jane Admin", reporterEmail: "jane@example.mw",
      category: "technical", priority: "high", title: "Attendance list is blank",
      description: "Teachers cannot see any students in today's attendance register." }]);
  } finally { await app.close(); }
});

test("support ticket creation rejects malformed input without calling persistence", async () => {
  let called = false;
  const app = buildApp(config, false, founder({ createPlatformSupportTicket: async () => { called = true; return {}; } }));
  try {
    const response = await app.inject({ method: "POST", url: "/api/v1/platform/support-tickets", payload: { schoolId, title: "No" } });
    assert.equal(response.statusCode, 400);
    assert.equal(called, false);
  } finally { await app.close(); }
});

test("ticket closure requires a resolution and audit reason", async () => {
  let called = false;
  const app = buildApp(config, false, founder({ updatePlatformSupportTicket: async () => { called = true; return true; } }));
  try {
    const response = await app.inject({ method: "PATCH", url: `/api/v1/platform/support-tickets/${ticketId}`,
      payload: { status: "closed", priority: "normal", reason: "Closing" } });
    assert.equal(response.statusCode, 400);
    assert.equal(called, false);
  } finally { await app.close(); }
});

test("ticket update forwards only validated fields with an audit reason", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, founder({ updatePlatformSupportTicket: async input => { calls.push(input); return true; } }));
  try {
    const response = await app.inject({ method: "PATCH", url: `/api/v1/platform/support-tickets/${ticketId}`,
      payload: { status: "resolved", priority: "high", assignee: "Founder", resolution: "Verified after retest.", reason: "School confirmed the fix." } });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(calls, [{ actorAuthUserId: authUserId, ticketId, status: "resolved", priority: "high",
      assignee: "Founder", resolution: "Verified after retest.", reason: "School confirmed the fix." }]);
  } finally { await app.close(); }
});

test("internal support notes require an authenticated Founder and valid ticket", async () => {
  const calls: unknown[] = [];
  const app = buildApp(config, false, founder({ addPlatformSupportNote: async input => { calls.push(input); return "note-id"; } }));
  try {
    const response = await app.inject({ method: "POST", url: `/api/v1/platform/support-tickets/${ticketId}/notes`, payload: { body: "Checked API logs; no matching error." } });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().data, "note-id");
    assert.deepEqual(calls, [{ actorAuthUserId: authUserId, ticketId, body: "Checked API logs; no matching error." }]);
  } finally { await app.close(); }
});

test("support routes fail closed without a verified Auth subject", async () => {
  let called = false;
  const app = buildApp(config, false, { authenticateRequest: async () => ({ userId, userStatus: "active" }),
    listPlatformSupportTickets: async () => { called = true; return []; } });
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/platform/support-tickets" });
    assert.equal(response.statusCode, 403);
    assert.equal(called, false);
  } finally { await app.close(); }
});
