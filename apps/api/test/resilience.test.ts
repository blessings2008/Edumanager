import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { registerRateLimiting, withCircuitBreakers } from "../src/resilience.js";

test("parent access is limited per student while allowing other students behind the same network", async () => {
  const app = Fastify();
  registerRateLimiting(app);
  let handlerCalls = 0;
  app.post("/api/v1/parent/access/verify", async () => { handlerCalls += 1; return { ok: true }; });
  await app.ready();
  const request = (studentIdNumber: string) => app.inject({
    method: "POST",
    url: "/api/v1/parent/access/verify",
    remoteAddress: "198.51.100.10",
    payload: { studentIdNumber, accessCode: "1234" },
  });
  try {
    for (let index = 0; index < 5; index += 1) {
      const response = await request("STUDENT-001");
      assert.equal(response.statusCode, 200);
      assert.ok(Number(response.headers["ratelimit-reset"]) > 0);
      assert.ok(Number(response.headers["ratelimit-reset"]) <= 60);
      assert.equal(response.headers["ratelimit-limit"], "5");
    }
    const limited = await request("STUDENT-001");
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.json().code, "RATE_LIMITED");
    assert.ok(Number(limited.headers["retry-after"]) > 0);
    assert.ok(Number(limited.headers["ratelimit-reset"]) <= 60);
    assert.equal(limited.headers["ratelimit-limit"], "5");
    assert.equal(handlerCalls, 5, "the route handler must not run after the subject limit is reached");

    const otherStudent = await request("STUDENT-002");
    assert.equal(otherStudent.statusCode, 200);
    assert.equal(handlerCalls, 6);
  } finally {
    await app.close();
  }
});

test("a failing adapter opens its own circuit without blocking healthy adapters", async () => {
  const adapters = withCircuitBreakers({
    async unstable() { throw new Error("upstream unavailable"); },
    async healthy() { return "ok"; },
  });
  for (let index = 0; index < 5; index += 1) {
    await assert.rejects(() => adapters.unstable(), /upstream unavailable/);
  }
  await assert.rejects(
    () => adapters.unstable(),
    (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "CIRCUIT_OPEN",
  );
  assert.equal(await adapters.healthy(), "ok");
});

test("rate limits use the forwarded client IP only when the proxy is explicitly trusted", async () => {
  const app = Fastify({ trustProxy: ["127.0.0.1"] });
  registerRateLimiting(app);
  let handlerCalls = 0;
  app.post("/api/v1/test-write", async () => { handlerCalls += 1; return { ok: true }; });
  await app.ready();
  const request = (clientIp: string) => app.inject({
    method: "POST",
    url: "/api/v1/test-write",
    remoteAddress: "127.0.0.1",
    headers: { "x-forwarded-for": clientIp },
    payload: {},
  });
  try {
    for (let index = 0; index < 300; index += 1) {
      const response = await request("198.51.100.10");
      assert.equal(response.statusCode, 200);
    }
    const limitedClient = await request("198.51.100.10");
    assert.equal(limitedClient.statusCode, 429);
    const separateClient = await request("203.0.113.20");
    assert.equal(separateClient.statusCode, 200);
    assert.equal(handlerCalls, 301);
  } finally {
    await app.close();
  }
});

test("parent authentication also has a per-client IP ceiling across many student IDs", async () => {
  const app = Fastify();
  registerRateLimiting(app);
  let handlerCalls = 0;
  app.post("/api/v1/parent/access/verify", async () => { handlerCalls += 1; return { ok: true }; });
  await app.ready();
  const request = (studentIdNumber: string) => app.inject({
    method: "POST",
    url: "/api/v1/parent/access/verify",
    remoteAddress: "198.51.100.30",
    payload: { studentIdNumber, accessCode: "1234" },
  });
  try {
    for (let index = 0; index < 300; index += 1) {
      const response = await request(`STUDENT-${String(index).padStart(4, "0")}`);
      assert.equal(response.statusCode, 200);
    }
    const limited = await request("STUDENT-0300");
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.json().code, "RATE_LIMITED");
    assert.equal(handlerCalls, 300);
  } finally {
    await app.close();
  }
});
