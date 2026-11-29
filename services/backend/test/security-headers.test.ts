import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import { buildApiServer } from "../src/api/server.ts";
import { buildServer } from "../src/shared/server.ts";
import { buildWebhooksServer } from "../src/webhooks/server.ts";
import { testApiDeps, testConfig, testWebhooksDeps } from "./helpers/deps.ts";
import { issueToken } from "./helpers/tokens.ts";

const EXPECTED = {
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "cross-origin-resource-policy": "same-origin",
  "strict-transport-security": "max-age=31536000",
};

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function server(): FastifyInstance {
  return app as FastifyInstance;
}

describe("security headers on every response of every backend service", () => {
  test("a successful response", async () => {
    app = buildApiServer(testConfig(), testApiDeps());

    const response = await server().inject({ method: "GET", url: "/healthz" });

    expect(response.statusCode).toBe(200);
    expect(response.headers).toMatchObject(EXPECTED);
  });

  test("an authentication failure", async () => {
    app = buildApiServer(testConfig(), testApiDeps());

    const response = await server().inject({ method: "GET", url: "/v1/me" });

    expect(response.statusCode).toBe(401);
    expect(response.headers).toMatchObject(EXPECTED);
  });

  test("an unknown path", async () => {
    app = buildApiServer(testConfig(), testApiDeps());

    const response = await server().inject({ method: "GET", url: "/nothing-here" });

    expect(response.statusCode).toBe(404);
    expect(response.headers).toMatchObject(EXPECTED);
  });

  test("a rate-limited API response", async () => {
    app = buildApiServer(
      testConfig(),
      testApiDeps({ rateLimits: { userPerMinute: 1, sensitive: {} } }),
    );
    const headers = { authorization: `Bearer ${await issueToken()}` };
    await server().inject({ method: "GET", url: "/v1/merchant", headers });

    const response = await server().inject({ method: "GET", url: "/v1/merchant", headers });

    expect(response.statusCode).toBe(429);
    expect(response.headers).toMatchObject(EXPECTED);
  });

  test("the webhook receiver", async () => {
    app = buildWebhooksServer(testConfig(), testWebhooksDeps());

    const response = await server().inject({
      method: "POST",
      url: "/webhooks/stripe",
      headers: { "content-type": "application/json" },
      payload: "{}",
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers).toMatchObject(EXPECTED);
  });

  test("a rate-limited webhook response", async () => {
    app = buildWebhooksServer(testConfig(), testWebhooksDeps({ rateLimits: { ipPerMinute: 1 } }));
    const post = () =>
      server().inject({
        method: "POST",
        url: "/webhooks/stripe",
        headers: { "content-type": "application/json" },
        payload: "{}",
      });
    await post();

    const response = await post();

    expect(response.statusCode).toBe(429);
    expect(response.headers).toMatchObject(EXPECTED);
  });

  test("the shared base used by the worker and the simulator", async () => {
    app = buildServer("worker", testConfig());

    const response = await server().inject({ method: "GET", url: "/healthz" });

    expect(response.headers).toMatchObject(EXPECTED);
  });

  test("a route that sets its own cache policy keeps it", async () => {
    app = buildServer("api", testConfig());
    app.get("/cacheable", async (_request, reply) => {
      reply.header("cache-control", "public, max-age=60");
      return { ok: true };
    });

    const response = await server().inject({ method: "GET", url: "/cacheable" });

    expect(response.headers["cache-control"]).toBe("public, max-age=60");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });
});
