import type { FastifyInstance, FastifyRequest } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import { API_RATE_LIMITS, resolveUserLimit } from "../src/api/rate-limits.ts";
import { buildApiServer } from "../src/api/server.ts";
import { addRateLimit, describeStoreError, registerRateLimiter } from "../src/shared/rate-limit.ts";
import { buildServer } from "../src/shared/server.ts";
import { buildWebhooksServer } from "../src/webhooks/server.ts";
import { testApiDeps, testConfig, testWebhooksDeps, unreachableRedis } from "./helpers/deps.ts";
import { issueToken } from "./helpers/tokens.ts";

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const ADDRESS = "10.0.0.1";
const LIMIT = 3;

function requestFor(method: string, url: string): FastifyRequest {
  return { method, routeOptions: { url } } as unknown as FastifyRequest;
}

function server(): FastifyInstance {
  return app as FastifyInstance;
}

// --- The webhook receiver: the one limit that counts addresses ---

describe("webhook receiver: limit per address", () => {
  function receiver(env: Record<string, string> = {}): void {
    app = buildWebhooksServer(
      testConfig(env),
      testWebhooksDeps({ rateLimits: { ipPerMinute: LIMIT } }),
    );
  }

  function post(address: string, headers: Record<string, string> = {}) {
    return server().inject({
      method: "POST",
      url: "/webhooks/stripe",
      headers: { "content-type": "application/json", ...headers },
      payload: "{}",
      remoteAddress: address,
    });
  }

  async function statuses(count: number, next: (i: number) => Promise<{ statusCode: number }>) {
    const seen: number[] = [];
    for (let i = 0; i < count; i++) {
      seen.push((await next(i)).statusCode);
    }
    return seen;
  }

  test("answers 429 in the standard error body once the budget is spent", async () => {
    receiver();

    const seen = await statuses(LIMIT, () => post(ADDRESS));
    const refused = await post(ADDRESS);

    expect(seen).toEqual([400, 400, 400]);
    expect(refused.statusCode).toBe(429);
    expect(refused.json().error.code).toBe("rate_limited");
    expect(refused.json().error.trace_id).toMatch(/^req_/);
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
  });

  test("counts each address separately", async () => {
    receiver();
    await statuses(LIMIT + 1, () => post("10.0.0.1"));

    const other = await post("10.0.0.2");

    expect(other.statusCode).toBe(400);
  });

  test("never limits the health check, which the platform polls", async () => {
    receiver();

    const seen = await statuses(LIMIT * 3, () =>
      server().inject({ method: "GET", url: "/healthz", remoteAddress: ADDRESS }),
    );

    expect(new Set(seen)).toEqual(new Set([200]));
  });

  test("counts requests to unknown paths too", async () => {
    receiver();

    const seen = await statuses(LIMIT + 1, () =>
      server().inject({ method: "GET", url: "/wp-login.php", remoteAddress: ADDRESS }),
    );

    expect(seen).toEqual([404, 404, 404, 429]);
  });

  test("ignores X-Forwarded-For unless a proxy is configured, so it cannot be spoofed", async () => {
    receiver();

    const seen = await statuses(LIMIT + 1, (i) =>
      post(ADDRESS, { "x-forwarded-for": `203.0.113.${i}` }),
    );

    expect(seen.at(-1)).toBe(429);
  });

  test("tells callers apart by the address one trusted proxy reports", async () => {
    receiver({ TRUST_PROXY_HOPS: "1" });

    const seen = await statuses(LIMIT * 2, (i) =>
      post(ADDRESS, { "x-forwarded-for": `203.0.113.${i}` }),
    );

    expect(new Set(seen)).toEqual(new Set([400]));
  });

  test("reads exactly one hop: what a client prepends does not change who it is", async () => {
    receiver({ TRUST_PROXY_HOPS: "1" });

    // The client invents a different first entry each time; the proxy always
    // appends the real address last. Trusting more than one hop would count
    // each request under a different address and never refuse.
    const seen = await statuses(LIMIT + 1, (i) =>
      post(ADDRESS, { "x-forwarded-for": `198.51.100.${i}, 203.0.113.9` }),
    );

    expect(seen).toEqual([400, 400, 400, 429]);
  });

  test("counts a whole IPv6 /64 as one caller", async () => {
    receiver();

    const seen = await statuses(LIMIT + 1, (i) => post(`2001:db8:0:0:${i + 1}::1`));

    expect(seen.at(-1)).toBe(429);
  });

  test("keeps different IPv6 networks apart", async () => {
    receiver();
    await statuses(LIMIT + 1, () => post("2001:db8:1::1"));

    const other = await post("2001:db8:2::1");

    expect(other.statusCode).toBe(400);
  });
});

// --- The API: the limit follows the person, never the address ---

describe("API: limit per user", () => {
  const GENERAL = { ...API_RATE_LIMITS, userPerMinute: LIMIT };

  async function asUser(userId: string, path: string, method: "GET" | "POST" | "PATCH" = "GET") {
    const token = await issueToken({ userId });
    return server().inject({
      method,
      url: path,
      headers: { authorization: `Bearer ${token}` },
      remoteAddress: ADDRESS,
    });
  }

  const BUSY = "11111111-1111-4111-8111-111111111111";
  const QUIET = "22222222-2222-4222-8222-222222222222";
  const REFUNDS = "/v1/payments/44444444-4444-4444-8444-444444444444/refunds";

  test("limits one user without touching another", async () => {
    app = buildApiServer(testConfig(), testApiDeps({ rateLimits: GENERAL }));

    const results: number[] = [];
    for (let i = 0; i < LIMIT + 1; i++) {
      results.push((await asUser(BUSY, "/v1/merchant")).statusCode);
    }
    const other = await asUser(QUIET, "/v1/merchant");

    expect(results.at(-1)).toBe(429);
    expect(results.slice(0, LIMIT)).not.toContain(429);
    expect(other.statusCode).not.toBe(429);
  });

  test("answers in the standard error body with Retry-After", async () => {
    app = buildApiServer(testConfig(), testApiDeps({ rateLimits: GENERAL }));
    for (let i = 0; i < LIMIT; i++) {
      await asUser(BUSY, "/v1/merchant");
    }

    const refused = await asUser(BUSY, "/v1/merchant");

    expect(refused.statusCode).toBe(429);
    expect(refused.json().error.code).toBe("rate_limited");
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
  });

  test("answers an unknown path with 404 to anyone, without checking a token or spending a budget", async () => {
    app = buildApiServer(testConfig(), testApiDeps({ rateLimits: GENERAL }));

    const seen: number[] = [];
    for (let i = 0; i < LIMIT * 5; i++) {
      seen.push(
        (await server().inject({ method: "GET", url: "/v1/no-such-thing", remoteAddress: ADDRESS }))
          .statusCode,
      );
    }

    // The not-found handler lives outside the /v1 scope where the token is
    // verified and the budget is spent. It costs a 404 and touches nothing.
    expect(new Set(seen)).toEqual(new Set([404]));
  });

  test("does not limit by address: the dashboard calls from one, for every user", async () => {
    app = buildApiServer(testConfig(), testApiDeps({ rateLimits: GENERAL }));

    const seen: number[] = [];
    for (let i = 0; i < 50; i++) {
      seen.push(
        (await server().inject({ method: "GET", url: "/v1/me", remoteAddress: ADDRESS }))
          .statusCode,
      );
    }

    expect(new Set(seen)).toEqual(new Set([401]));
  });

  test("allows a refund request only ten times a minute", async () => {
    app = buildApiServer(testConfig(), testApiDeps());

    const seen: number[] = [];
    for (let i = 0; i < 11; i++) {
      seen.push((await asUser(BUSY, REFUNDS, "POST")).statusCode);
    }

    expect(seen.slice(0, 10)).not.toContain(429);
    expect(seen[10]).toBe(429);
  });

  test("keeps the strict refund budget apart from the general one", async () => {
    app = buildApiServer(testConfig(), testApiDeps());
    for (let i = 0; i < 11; i++) {
      await asUser(BUSY, REFUNDS, "POST");
    }

    const other = await asUser(BUSY, "/v1/merchant");

    expect(other.statusCode).not.toBe(429);
  });
});

describe("API: the table of sensitive routes", () => {
  async function registeredRoutes(): Promise<{ method: string; url: string }[]> {
    const instance = buildApiServer(testConfig(), testApiDeps());
    app = instance;
    const routes: { method: string; url: string }[] = [];
    instance.addHook("onRoute", (route) => {
      for (const method of [route.method].flat()) {
        routes.push({ method, url: route.url });
      }
    });
    await instance.ready();
    return routes;
  }

  test("every key names a route that exists, so a rename cannot silently drop a budget", async () => {
    await registeredRoutes();

    for (const key of Object.keys(API_RATE_LIMITS.sensitive)) {
      const [method = "", url = ""] = key.split(" ");
      expect(server().hasRoute({ method: method as "POST", url }), key).toBe(true);
    }
  });

  test("every route that changes something has its own budget, or is exempt on purpose", async () => {
    const exempt: string[] = [];

    const routes = await registeredRoutes();

    const unbudgeted = routes
      .filter((route) => route.url.startsWith("/v1/"))
      .filter((route) => ["POST", "PUT", "PATCH", "DELETE"].includes(route.method))
      .map((route) => `${route.method} ${route.url}`)
      .filter((key) => !(key in API_RATE_LIMITS.sensitive) && !exempt.includes(key));
    expect(unbudgeted).toEqual([]);
  });

  test("a HEAD request has the budget of the GET it mirrors, for every sensitive GET", async () => {
    const sensitiveGets = Object.keys(API_RATE_LIMITS.sensitive).filter((key) =>
      key.startsWith("GET "),
    );
    expect(sensitiveGets.length).toBeGreaterThan(0);

    for (const key of sensitiveGets) {
      const url = key.slice("GET ".length);
      const get = resolveUserLimit(requestFor("GET", url), "user", API_RATE_LIMITS);
      const head = resolveUserLimit(requestFor("HEAD", url), "user", API_RATE_LIMITS);

      expect(head.perMinute, key).toBe(get.perMinute);
      // Same counter, so a HEAD cannot be used to get a second budget.
      expect(head.key, key).toBe(get.key);
    }
  });

  test("a HEAD request is rate limited like its GET through the whole server", async () => {
    const limits = {
      ...API_RATE_LIMITS,
      sensitive: { ...API_RATE_LIMITS.sensitive, "GET /v1/me/export": 2 },
    };
    app = buildApiServer(testConfig(), testApiDeps({ rateLimits: limits }));
    const token = await issueToken({ userId: "33333333-3333-4333-8333-333333333333" });
    const send = (method: "GET" | "HEAD") =>
      server().inject({
        method,
        url: "/v1/me/export",
        headers: { authorization: `Bearer ${token}` },
        remoteAddress: ADDRESS,
      });

    await send("GET");
    await send("HEAD");
    const third = await send("HEAD");

    expect(third.statusCode).toBe(429);
  });
});

// --- When the counters are down ---

describe("when the limit store is unreachable", () => {
  test("the API keeps serving: the token check and the database rules still hold", async () => {
    app = buildApiServer(testConfig(), testApiDeps({ rateLimitRedis: unreachableRedis() }));
    const token = await issueToken();

    const response = await server().inject({
      method: "GET",
      url: "/v1/merchant",
      headers: { authorization: `Bearer ${token}` },
    });

    // It reached the handler (which has no database here) instead of being refused.
    expect([429, 503]).not.toContain(response.statusCode);
  });

  test("the webhook receiver refuses, and the provider retries later", async () => {
    app = buildWebhooksServer(
      testConfig(),
      testWebhooksDeps({ rateLimitRedis: unreachableRedis() }),
    );

    const response = await server().inject({
      method: "POST",
      url: "/webhooks/stripe",
      headers: { "content-type": "application/json" },
      payload: "{}",
    });

    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe("rate_limiter_unavailable");
  });

  test("the health check does not depend on the limit store", async () => {
    app = buildWebhooksServer(
      testConfig(),
      testWebhooksDeps({ rateLimitRedis: unreachableRedis() }),
    );

    const response = await server().inject({ method: "GET", url: "/healthz" });

    expect(response.statusCode).toBe(200);
  });

  test("a bug in working out who is calling is an error, never a reason to fail open", async () => {
    app = buildServer("api", testConfig());
    registerRateLimiter(app, "bug", undefined);
    addRateLimit(app, {
      name: "bug",
      resolve: () => {
        throw new Error("the caller could not be worked out");
      },
      onStoreFailure: "allow",
    });
    app.get("/anything", async () => ({ ok: true }));

    const response = await server().inject({ method: "GET", url: "/anything" });

    expect(response.statusCode).toBe(500);
    expect(response.json().error.code).toBe("internal_error");
  });
});

describe("describeStoreError", () => {
  test("keeps the code and the message and drops what ioredis attaches", () => {
    const error = Object.assign(new Error("WRONGPASS invalid username-password pair"), {
      code: "ERR",
      command: { name: "hello", args: ["3", "AUTH", "default", "S3CRET-TOKEN-VALUE"] },
    });

    const described = describeStoreError(error);

    expect(described).toEqual({ code: "ERR", message: "WRONGPASS invalid username-password pair" });
    expect(JSON.stringify(described)).not.toContain("S3CRET-TOKEN-VALUE");
  });

  test("copes with something that is not an error", () => {
    expect(describeStoreError("boom")).toEqual({ code: undefined, message: "unknown error" });
  });
});
