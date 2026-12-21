import { createHash } from "node:crypto";
import { createClient } from "redis";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";

type CircuitState = "closed" | "open" | "half-open";

class CircuitBreaker {
  private state: CircuitState = "closed";
  private failures = 0;
  private openedAt = 0;
  private probeInFlight = false;

  constructor(private readonly name: string, private readonly threshold = 5, private readonly resetAfterMs = 15_000) {}

  async execute<T>(operation: () => Promise<T>): Promise<T> {
    if (this.state === "open") {
      if (Date.now() - this.openedAt < this.resetAfterMs) {
        throw Object.assign(new Error(`Dependency circuit is open: ${this.name}`), { code: "CIRCUIT_OPEN" });
      }
      this.state = "half-open";
    }
    if (this.state === "half-open") {
      if (this.probeInFlight) {
        throw Object.assign(new Error(`Dependency recovery probe is already running: ${this.name}`), { code: "CIRCUIT_OPEN" });
      }
      this.probeInFlight = true;
    }
    try {
      const result = await operation();
      this.failures = 0;
      this.state = "closed";
      return result;
    } catch (error) {
      this.failures += 1;
      if (this.state === "half-open" || this.failures >= this.threshold) {
        this.state = "open";
        this.openedAt = Date.now();
      }
      throw error;
    } finally {
      this.probeInFlight = false;
    }
  }
}

export function withCircuitBreakers<T extends object>(target: T): T {
  const breakers = new Map<PropertyKey, CircuitBreaker>();
  return new Proxy(target, {
    get(source, property, receiver) {
      const value: unknown = Reflect.get(source, property, receiver);
      if (typeof value !== "function") return value;
      let breaker = breakers.get(property);
      if (!breaker) {
        breaker = new CircuitBreaker(String(property));
        breakers.set(property, breaker);
      }
      return (...args: unknown[]) => breaker!.execute(
        () => Reflect.apply(value, source, args) as Promise<unknown>,
      );
    },
  });
}

type Bucket = { count: number; resetAt: number };
type RatePolicy = { name: string; ipLimit: number; subjectLimit: number };
const RATE_WINDOW_MS = 60_000;
const REDIS_INCREMENT_SCRIPT = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then redis.call("PEXPIRE", KEYS[1], ARGV[1]) end
local ttl = redis.call("PTTL", KEYS[1])
return { current, ttl }
`;

function ratePolicy(method: string, route: string): RatePolicy {
  if (route.includes("/api/v1/parent/access/verify") || route.includes("/api/v1/parent/access/setup")) return { name: "parent-auth", ipLimit: 10_000, subjectLimit: 5 };
  if (route.includes("/parent/session") && method === "DELETE") return { name: "parent-session", ipLimit: 120, subjectLimit: 10 };
  if (/parent-access-code|parent-access-codes/.test(route)) return { name: "parent-code", ipLimit: 300, subjectLimit: 10 };
  if (route.includes("/finance/") && !["GET", "HEAD", "OPTIONS"].includes(method)) return { name: "finance-write", ipLimit: 180, subjectLimit: 60 };
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) return { name: "write", ipLimit: 300, subjectLimit: 120 };
  return { name: "read", ipLimit: 600, subjectLimit: 300 };
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex").slice(0, 24);
}

/** Uses shared Redis counters when REDIS_URL is configured; local buckets remain for isolated tests/dev. */
export function registerRateLimiting(app: FastifyInstance): void {
  const buckets = new Map<string, Bucket>();
  const redisUrl = process.env.REDIS_URL;
  const redis = redisUrl ? createClient({ url: redisUrl }) : null;
  let connectPromise: Promise<void> | null = null;

  if (redis) {
    redis.on("error", (error) => app.log.error({ err: error }, "Rate-limit Redis connection error"));
  }

  const ensureRedis = async (): Promise<void> => {
    if (!redis || redis.isReady) return;
    if (!connectPromise) {
      connectPromise = redis.connect().then(() => undefined).catch((error: unknown) => {
        connectPromise = null;
        throw error;
      });
    }
    await connectPromise;
  };

  const consume = async (key: string, limit: number, reply: FastifyReply, request: FastifyRequest): Promise<boolean> => {
    const now = Date.now();
    let count: number;
    let resetInSeconds: number;

    if (redis) {
      try {
        await ensureRedis();
        const result = await redis.eval(REDIS_INCREMENT_SCRIPT, {
          keys: [`edumanager:rate-limit:${digest(key)}`],
          arguments: [String(RATE_WINDOW_MS)],
        }) as [number | string, number | string];
        count = Number(result[0]);
        resetInSeconds = Math.max(1, Math.ceil(Number(result[1]) / 1000));
      } catch (error) {
        request.log.error({ err: error }, "Shared rate-limit store unavailable");
        reply.code(503).send({
          error: "Service Unavailable",
          message: "Request protection is temporarily unavailable. Please retry shortly.",
          code: "RATE_LIMIT_STORE_UNAVAILABLE",
        });
        return false;
      }
    } else {
      let bucket = buckets.get(key);
      if (!bucket || bucket.resetAt <= now) {
        bucket = { count: 0, resetAt: now + RATE_WINDOW_MS };
        buckets.set(key, bucket);
      }
      bucket.count += 1;
      count = bucket.count;
      resetInSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    }

    reply.header("RateLimit-Limit", String(limit));
    reply.header("RateLimit-Remaining", String(Math.max(0, limit - count)));
    reply.header("RateLimit-Reset", String(resetInSeconds));
    if (count <= limit) return true;

    reply.header("Retry-After", String(resetInSeconds));
    reply.code(429).send({
      error: "Too Many Requests",
      message: "Too many requests. Please wait a moment and try again.",
      code: "RATE_LIMITED",
    });
    return false;
  };

  app.addHook("onRequest", async (request: FastifyRequest, reply: FastifyReply) => {
    const route = request.routeOptions.url ?? request.url.split("?")[0] ?? "/";
    const policy = ratePolicy(request.method, route);
    reply.header("RateLimit-Limit", String(policy.ipLimit));
    if (!await consume(`${request.ip}:${policy.name}`, policy.ipLimit, reply, request)) return;

    const authorization = request.headers.authorization;
    if (authorization?.startsWith("Bearer ") && !await consume(
      `token:${digest(authorization.slice(7))}:${policy.name}`, policy.subjectLimit, reply, request,
    )) return;
  });

  app.addHook("preValidation", async (request: FastifyRequest, reply: FastifyReply) => {
    const route = request.routeOptions.url ?? request.url.split("?")[0] ?? "/";
    const policy = ratePolicy(request.method, route);
    const body = request.body;
    const params = request.params as Record<string, unknown> | undefined;
    let subject: string | undefined;
    if (body && typeof body === "object" && !Array.isArray(body)) {
      const candidate = (body as Record<string, unknown>).studentIdNumber;
      if (typeof candidate === "string" && candidate.trim()) subject = candidate.trim().toLowerCase();
    }
    if (!subject && typeof params?.studentId === "string") subject = params.studentId;
    if (!subject) return;
    await consume(`subject:${digest(subject)}:${policy.name}`, policy.subjectLimit, reply, request);
  });
}
