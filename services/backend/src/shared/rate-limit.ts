import rateLimit, { normalizeIP } from "@fastify/rate-limit";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Redis } from "ioredis";
import { ALERT_MESSAGES } from "./alert-messages.ts";
import { HttpError } from "./errors.ts";

const WINDOW_MS = 60_000;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVICE_UNAVAILABLE = 503;
const HEALTH_PATH = "/healthz";

// Short on purpose: when the store is down a request should fail fast, not wait.
const REDIS_CONNECT_TIMEOUT_MS = 500;
const REDIS_COMMAND_TIMEOUT_MS = 500;
const REDIS_RECONNECT_STEP_MS = 200;
const REDIS_RECONNECT_MAX_MS = 5000;

/**
 * What a limit does when its counters cannot be reached.
 *
 * - `allow`: serve the request without counting it. For layers whose job is
 *   only to slow abuse down, where another control still holds.
 * - `refuse`: answer 503. For a layer that is the only thing between the
 *   internet and a write, where the caller will retry on its own.
 *
 * Either way the failure is logged: the plugin's own `skipOnError` would swallow
 * it, so it is not used.
 */
export type OnStoreFailure = "allow" | "refuse";

/** Who is being counted and how many requests a minute they get. */
export interface LimitResolution {
  /** Identifies the caller. Never logged: it may be an address or a user id. */
  readonly key: string;
  readonly perMinute: number;
}

/** One limit: what is counted, how many requests a minute, and what to do if the store is down. */
export interface LimitLayer {
  /** Namespaces the counters, so two layers never share a key. */
  readonly name: string;
  /**
   * Works out the caller and their budget once per request. If it throws, that
   * is a bug and the request fails with a 500; it is not treated as a store
   * failure and never fails open.
   */
  readonly resolve: (request: FastifyRequest) => LimitResolution;
  readonly onStoreFailure: OnStoreFailure;
}

/**
 * The address to count a caller under: the one Fastify resolved (which honours
 * TRUST_PROXY_HOPS and nothing else), with IPv6 grouped by /64 and IPv4-mapped
 * addresses folded to IPv4, so one network cannot spread over many counters.
 */
export function addressKey(request: FastifyRequest): string {
  return normalizeIP(request.ip);
}

/**
 * What to log about a failure of the counters. Never the error object itself:
 * ioredis attaches the command that failed, and for a failed login that
 * includes the Redis password, and for a counter it includes the caller's key.
 */
export function describeStoreError(error: unknown): { code: string | undefined; message: string } {
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    return { code: typeof code === "string" ? code : undefined, message: error.message };
  }
  return { code: undefined, message: "unknown error" };
}

/**
 * Connects to the shared counters. Commands fail at once while the connection
 * is down (no offline queue), so an outage costs one fast error per request
 * instead of a queue that grows.
 */
export function createRateLimitRedis(url: string, onError: (error: Error) => void): Redis {
  const client = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
    commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
    retryStrategy: (attempt) => Math.min(attempt * REDIS_RECONNECT_STEP_MS, REDIS_RECONNECT_MAX_MS),
  });
  client.on("error", onError);
  return client;
}

/**
 * Registers the counters once per server. Without `redis` they live in this
 * process, which is right for tests and wrong for more than one instance.
 * The counters are namespaced by service as a precaution, so two services
 * sharing a Redis can never share a key.
 */
export function registerRateLimiter(
  app: FastifyInstance,
  service: string,
  redis: Redis | undefined,
): void {
  app.register(rateLimit, {
    global: false,
    redis,
    nameSpace: `acme-pay:rl:${service}:`,
    // The health check is polled by the platform and must not spend a budget.
    allowList: (request) => request.routeOptions.url === HEALTH_PATH,
  });
  if (redis !== undefined) {
    app.addHook("onClose", async () => {
      redis.disconnect();
    });
  }
}

/**
 * Adds a limit to every route of `app`, including its descendants and unknown
 * paths. Fastify resolves hooks when the server is ready, so it makes no
 * difference whether a route is declared before or after this call; what
 * matters is the order of the hooks themselves (a limit that needs the
 * caller's identity must be added after the hook that verifies the token).
 */
export function addRateLimit(app: FastifyInstance, layer: LimitLayer): void {
  const resolved = new WeakMap<FastifyRequest, LimitResolution>();
  const resolution = (request: FastifyRequest): LimitResolution => {
    const found = resolved.get(request);
    if (found === undefined) {
      throw new Error("rate limit consulted before it was resolved");
    }
    return found;
  };
  let check: ReturnType<FastifyInstance["createRateLimit"]> | undefined;

  app.addHook("onRequest", async (request, reply) => {
    check ??= app.createRateLimit({
      timeWindow: WINDOW_MS,
      max: (current) => resolution(current).perMinute,
      keyGenerator: (current) => `${layer.name}:${resolution(current).key}`,
      skipOnError: false,
    });
    resolved.set(request, layer.resolve(request));

    let limit: Awaited<ReturnType<typeof check>>;
    try {
      limit = await check(request);
    } catch (error) {
      request.log.warn(
        { ...describeStoreError(error), limit: layer.name },
        "rate limit store failed",
      );
      if (layer.onStoreFailure === "allow") {
        return;
      }
      throw new HttpError(
        HTTP_SERVICE_UNAVAILABLE,
        "rate_limiter_unavailable",
        "Try again in a moment",
      );
    }

    if (!limit.isAllowed && limit.isExceeded) {
      // The route, never who: logs carry no addresses and no user ids.
      request.log.info(
        { limit: layer.name, route: request.routeOptions.url ?? "unmatched" },
        ALERT_MESSAGES.rateLimited,
      );
      reply.header("retry-after", String(Math.max(1, limit.ttlInSeconds)));
      throw new HttpError(HTTP_TOO_MANY_REQUESTS, "rate_limited", "Too many requests");
    }
  });
}
