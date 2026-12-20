import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";

type CircuitState = "closed" | "open" | "half-open";

class CircuitBreaker {
  private state: CircuitState = "closed";
  private failures = 0;
  private openedAt = 0;
  private probeInFlight = false;

  constructor(
    private readonly name: string,
    private readonly threshold = 5,
    private readonly resetAfterMs = 15_000,
  ) {}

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

/**
 * Wraps each external adapter independently. A failing Supabase/auth adapter
 * therefore cannot trip unrelated services. Only thrown failures count.
 */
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
const RATE_WINDOW_MS = 60_000;

function ratePolicy(method: string, route: string): { limit: number; name: string } {
  if (/\/api\/v1\/parent\/access\/(verify|setup)/.test(route)) return { limit: 5, name: "parent-auth" };
  if (/\/parent\/session/.test(route) && method === "DELETE") return { limit: 10, name: "parent-session" };
  if (/parent-access-code|parent-access-codes/.test(route)) return { limit: 10, name: "parent-code" };
  if (/\/finance\//.test(route) && !["GET", "HEAD", "OPTIONS"].includes(method)) return { limit: 30, name: "finance-write" };
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) return { limit: 90, name: "write" };
  return { limit: 240, name: "read" };
}

/** In-process fixed-window limiter. Use one API instance or replace the store with shared Redis/DB storage before horizontal scaling. */
export function registerRateLimiting(app: FastifyInstance): void {
  const buckets = new Map<string, Bucket>();
  app.addHook("onRequest", async (request: FastifyRequest, reply: FastifyReply) => {
    const route = request.routeOptions.url ?? request.url.split("?")[0] ?? "/";
    const policy = ratePolicy(request.method, route);
    const now = Date.now();
    const key = `${request.ip}:${policy.name}`;
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + RATE_WINDOW_MS };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (buckets.size > 10_000) {
      for (const [entry, value] of buckets) if (value.resetAt <= now) buckets.delete(entry);
    }
    reply.header("RateLimit-Limit", String(policy.limit));
    reply.header("RateLimit-Remaining", String(Math.max(0, policy.limit - bucket.count)));
    reply.header("RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));
    if (bucket.count > policy.limit) {
      reply.header("Retry-After", String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      return reply.code(429).send({
        error: "Too Many Requests",
        message: "Too many requests. Please wait a moment and try again.",
        code: "RATE_LIMITED",
      });
    }
  });
}
