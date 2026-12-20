import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { registerRateLimiting, withCircuitBreakers } from "../src/resilience.js";

test("parent access endpoints are rate limited with a retry hint", async () => {
  const app = Fastify();
  registerRateLimiting(app);
  app.post("/api/v1/parent/access/verify", async () => ({ ok: true }));
  await app.ready();
  try {
    for (let index = 0; index < 5; index += 1) {
      const response = await app.inject({ method: "POST", url: "/api/v1/parent/access/verify", remoteAddress: "198.51.100.10" });
      assert.equal(response.statusCode, 200);
    }
    const limited = await app.inject({ method: "POST", url: "/api/v1/parent/access/verify", remoteAddress: "198.51.100.10" });
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.json().code, "RATE_LIMITED");
    assert.ok(Number(limited.headers["retry-after"]) > 0);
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
