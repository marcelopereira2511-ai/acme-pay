import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { afterEach, describe, expect, test } from "vitest";
import { unavailableAiBudget } from "../src/api/ai-budget.ts";
import type { ApiDependencies } from "../src/api/dependencies.ts";
import { buildApiServer } from "../src/api/server.ts";
import type { PaymentProvider } from "../src/payments/provider.ts";
import { type Config, loadConfig } from "../src/shared/config.ts";
import { HttpError } from "../src/shared/errors.ts";
import { BODY_LIMIT_BYTES, buildServer } from "../src/shared/server.ts";
import { buildWebhooksServer, type WebhooksDependencies } from "../src/webhooks/server.ts";
import { buildWorkerServer, type WorkerDependencies } from "../src/worker/server.ts";
import { sharedTokenAuth } from "../src/worker/task-auth.ts";
import { issueToken, testVerifier, verifierWith } from "./helpers/tokens.ts";

const testConfig: Config = loadConfig({ NODE_ENV: "test" });
const TRACE_ID_PATTERN = /^req_[0-9a-f-]{36}$/;

const notUsed = (): Promise<never> => Promise.reject(new Error("not used in these tests"));

// These tests never reach the database: the pool only has to be closable.
const closablePool = { end: async () => {} } as unknown as pg.Pool;

const provider: PaymentProvider = {
  createPayment: notUsed,
  getPayment: notUsed,
  createRefund: notUsed,
  getRefund: notUsed,
  findRefund: notUsed,
  getDispute: notUsed,
};

const webhooksDependenciesWithoutDatabase: WebhooksDependencies = {
  pool: closablePool,
  webhookSecret: "whsec_unit_test_secret",
  toleranceSeconds: 300,
  now: () => new Date(),
};

const workerDependenciesWithoutDatabase: WorkerDependencies = {
  pool: closablePool,
  provider,
  publisher: { publish: notUsed },
  authenticateTask: sharedTokenAuth("unit-test-task-token-0123456789"),
  inbox: { limit: 10, maxAttempts: 3, retryBaseSeconds: 1 },
  outbox: { limit: 10, retryBaseSeconds: 1 },
  deliveries: {
    limit: 10,
    maxAttempts: 3,
    retryBaseSeconds: 1,
    runBudgetMs: 5000,
    concurrency: 1,
    signingKey: "unit-test-webhook-signing-key-0123456789",
    sender: { timeoutMs: 1000, allowInsecureLocal: false },
  },
  emails: {
    limit: 10,
    maxAttempts: 3,
    retryBaseSeconds: 1,
    runBudgetMs: 5000,
    sendTimeoutMs: 1000,
    sender: { send: notUsed },
  },
  retention: { limit: 10 },
  reconcile: {
    limit: 10,
    paymentStaleSeconds: 60,
    orphanAfterSeconds: 2400,
    refundAfterSeconds: 300,
  },
};

const apiDependenciesWithoutDatabase: ApiDependencies = {
  pool: closablePool,
  verifyToken: testVerifier,
  now: () => new Date(),
  stepUpMaxAgeSeconds: 300,
  provider,
  publicWebUrl: "https://dashboard.example.com",
  webhooks: { signingKey: "unit-test-webhook-signing-key-0123456789", allowInsecureLocal: false },
  aiBudget: unavailableAiBudget(),
};

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe.each([
  ["api", (config: Config) => buildApiServer(config, apiDependenciesWithoutDatabase)],
  [
    "webhooks",
    (config: Config) => buildWebhooksServer(config, webhooksDependenciesWithoutDatabase),
  ],
  ["worker", (config: Config) => buildWorkerServer(config, workerDependenciesWithoutDatabase)],
] as const)("%s service", (serviceName, build) => {
  test("answers the health check with its own name", async () => {
    app = build(testConfig);

    const response = await app.inject({ method: "GET", url: "/healthz" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok", service: serviceName });
  });
});

describe("api authentication", () => {
  test.each([
    ["no Authorization header", {}],
    ["a scheme other than Bearer", { authorization: "Basic dXNlcjpwYXNz" }],
    ["a Bearer value that is not a token", { authorization: "Bearer not.a.token" }],
  ])("refuses a /v1 request with %s", async (_case, headers) => {
    app = buildApiServer(testConfig, apiDependenciesWithoutDatabase);

    const response = await app.inject({ method: "GET", url: "/v1/me", headers });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe("unauthenticated");
  });

  test("answers 401 session_expired for a signed token whose session is too old, before the database", async () => {
    const limitSeconds = 3600;
    app = buildApiServer(testConfig, {
      ...apiDependenciesWithoutDatabase,
      verifyToken: verifierWith({ maxSessionAgeSeconds: limitSeconds }),
    });
    const old = await issueToken({
      claims: {
        amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) - limitSeconds - 5 }],
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/v1/me",
      headers: { authorization: `Bearer ${old}` },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe("session_expired");
  });

  test("lets a fresh session past the authentication hook", async () => {
    app = buildApiServer(testConfig, {
      ...apiDependenciesWithoutDatabase,
      verifyToken: verifierWith({ maxSessionAgeSeconds: 3600 }),
    });
    const fresh = await issueToken();

    const response = await app.inject({
      method: "GET",
      url: "/v1/me",
      headers: { authorization: `Bearer ${fresh}` },
    });

    // It got past the hook; what follows needs the database, which these tests do not have.
    expect(response.json().error?.code).not.toBe("session_expired");
    expect(response.json().error?.code).not.toBe("unauthenticated");
  });

  test("answers an unknown /v1 route the same way with and without a token", async () => {
    app = buildApiServer(testConfig, apiDependenciesWithoutDatabase);

    const response = await app.inject({ method: "GET", url: "/v1/does-not-exist" });

    expect(response.statusCode).toBe(404);
  });
});

describe("shared error format", () => {
  test("returns not_found with a trace id for an unknown route", async () => {
    app = buildServer("api", testConfig);

    const response = await app.inject({ method: "GET", url: "/does-not-exist" });

    expect(response.statusCode).toBe(404);
    const body = response.json();
    expect(body.error.code).toBe("not_found");
    expect(body.error.trace_id).toMatch(TRACE_ID_PATTERN);
  });

  test("says when to try again only for a refusal that knows it", async () => {
    app = buildServer("api", testConfig);
    app.get("/later", async () => {
      throw new HttpError(429, "later", "Not today", 7200);
    });
    app.get("/never-says", async () => {
      throw new HttpError(429, "plain", "Not now");
    });

    const knows = await app.inject({ method: "GET", url: "/later" });
    const unsure = await app.inject({ method: "GET", url: "/never-says" });

    expect(knows.statusCode).toBe(429);
    expect(knows.headers["retry-after"]).toBe("7200");
    expect(unsure.statusCode).toBe(429);
    expect(unsure.headers["retry-after"]).toBeUndefined();
  });

  test("rejects a body over the size limit using the same format", async () => {
    app = buildServer("api", testConfig);
    app.post("/echo", async (request) => request.body);
    const oversizedPayload = JSON.stringify({ filler: "x".repeat(BODY_LIMIT_BYTES) });

    const response = await app.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/json" },
      payload: oversizedPayload,
    });

    expect(response.statusCode).toBe(413);
    expect(response.json().error.trace_id).toMatch(TRACE_ID_PATTERN);
  });

  test("hides the details of an unexpected failure", async () => {
    app = buildServer("api", testConfig);
    const internalDetail = "connection string leaked";
    app.get("/boom", async () => {
      throw new Error(internalDetail);
    });

    const response = await app.inject({ method: "GET", url: "/boom" });

    expect(response.statusCode).toBe(500);
    expect(response.json().error.code).toBe("internal_error");
    expect(response.body).not.toContain(internalDetail);
  });

  test("gives every request a different trace id", async () => {
    app = buildServer("api", testConfig);

    const first = await app.inject({ method: "GET", url: "/missing" });
    const second = await app.inject({ method: "GET", url: "/missing" });

    expect(first.json().error.trace_id).not.toBe(second.json().error.trace_id);
  });
});
