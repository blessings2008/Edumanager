import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { registerRateLimiting, withCircuitBreakers } from "../src/resilience.js";

test("parent access is limited per student while allowing other students behind the same network", async () => {
  const app = Fastify();
  registerRateLimiting(app);
  app.post("/api/v1/parent/access/verify", async () => ({ ok: true }));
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
    }
    const limited = await request("STUDENT-001");
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.json().code, "RATE_LIMITED");
    assert.ok(Number(limited.headers["retry-after"]) > 0);
    assert.ok(Number(limited.headers["ratelimit-reset"]) <= 60);

    const otherStudent = await request("STUDENT-002");
    assert.equal(otherStudent.statusCode, 200);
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
