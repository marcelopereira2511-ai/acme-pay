import { readFileSync } from "node:fs";
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import { beforeAll, describe, expect, test } from "vitest";
import { LOCAL_WEBHOOK_SIGNING_KEY } from "../src/shared/service-config.ts";
import { loadWebhooksConfig } from "../src/webhooks/config.ts";
import { loadWorkerConfig } from "../src/worker/config.ts";
import { metadataAccessToken } from "../src/worker/metadata-token.ts";
import type { OutboxEvent } from "../src/worker/outbox.ts";
import { createPubSubPublisher, PUBSUB_CLOUD_URL } from "../src/worker/pubsub.ts";
import { googleIdentityAuth, sharedTokenAuth } from "../src/worker/task-auth.ts";

type SigningKey = Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];

const AUDIENCE = "https://acme-pay-worker-abc-ew.a.run.app";
const SCHEDULER = "acme-pay-scheduler@acme-pay-demo.iam.gserviceaccount.com";

describe("task authorisation by shared token", () => {
  const authenticate = sharedTokenAuth("a-task-token-of-24-characters");

  test("accepts the token as a bearer and nothing else", async () => {
    expect(await authenticate("Bearer a-task-token-of-24-characters")).toBe(true);
    expect(await authenticate("Bearer a-task-token-of-24-characterX")).toBe(false);
    expect(await authenticate("a-task-token-of-24-characters")).toBe(false);
    expect(await authenticate("Bearer ")).toBe(false);
    expect(await authenticate(undefined)).toBe(false);
  });
});

describe("task authorisation by the scheduler's Google identity", () => {
  let privateKey: SigningKey;
  let strangerKey: SigningKey;
  let keys: ReturnType<typeof createLocalJWKSet>;

  beforeAll(async () => {
    const google = await generateKeyPair("RS256");
    const stranger = await generateKeyPair("RS256");
    privateKey = google.privateKey;
    strangerKey = stranger.privateKey;
    const jwk: JWK = { ...(await exportJWK(google.publicKey)), kid: "google-1", alg: "RS256" };
    keys = createLocalJWKSet({ keys: [jwk] });
  });

  async function token(
    claims: Record<string, unknown>,
    options: { key?: SigningKey; audience?: string; issuer?: string; expires?: string } = {},
  ): Promise<string> {
    return new SignJWT({ email: SCHEDULER, email_verified: true, ...claims })
      .setProtectedHeader({ alg: "RS256", kid: "google-1" })
      .setIssuer(options.issuer ?? "https://accounts.google.com")
      .setAudience(options.audience ?? AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(options.expires ?? "5m")
      .sign(options.key ?? privateKey);
  }

  const authenticate = () => googleIdentityAuth({ audience: AUDIENCE, email: SCHEDULER, keys });

  test("accepts a token Google signed for the scheduler, made for this worker", async () => {
    expect(await authenticate()(`Bearer ${await token({})}`)).toBe(true);
  });

  test("refuses another account, even one Cloud Run would let invoke", async () => {
    const other = await token({ email: "deployer@acme-pay-demo.iam.gserviceaccount.com" });
    expect(await authenticate()(`Bearer ${other}`)).toBe(false);
  });

  test("refuses an address that is not verified", async () => {
    expect(await authenticate()(`Bearer ${await token({ email_verified: false })}`)).toBe(false);
  });

  test("refuses a token made for another service", async () => {
    const elsewhere = await token({}, { audience: "https://acme-pay-api-abc-ew.a.run.app" });
    expect(await authenticate()(`Bearer ${elsewhere}`)).toBe(false);
  });

  test("refuses a token from another issuer, another key, or one that expired", async () => {
    const issuer = await token({}, { issuer: "https://evil.example.com" });
    const key = await token({}, { key: strangerKey });
    const expired = await token({}, { expires: "-1m" });
    for (const candidate of [issuer, key, expired]) {
      expect(await authenticate()(`Bearer ${candidate}`)).toBe(false);
    }
  });

  test("refuses anything that is not a bearer token", async () => {
    expect(await authenticate()(undefined)).toBe(false);
    expect(await authenticate()("Bearer not-a-jwt")).toBe(false);
    expect(await authenticate()(await token({}))).toBe(false);
  });
});

describe("access token from the metadata server", () => {
  function metadataServer(answers: Array<{ status: number; body: unknown }>) {
    const calls: Array<{ url: string; headers: Headers }> = [];
    const fake = (async (url: string | URL | Request, init: RequestInit = {}) => {
      calls.push({ url: String(url), headers: new Headers(init.headers) });
      const answer = answers.shift() ?? { status: 500, body: {} };
      return new Response(JSON.stringify(answer.body), { status: answer.status });
    }) as typeof fetch;
    return { fake, calls };
  }

  test("asks once, with the metadata header, and keeps the token until near its end", async () => {
    let now = 0;
    const { fake, calls } = metadataServer([
      { status: 200, body: { access_token: "first", expires_in: 3600 } },
      { status: 200, body: { access_token: "second", expires_in: 3600 } },
    ]);
    const token = metadataAccessToken({ timeoutMs: 1000, fetch: fake, now: () => now });

    expect(await token()).toBe("first");
    now = 3539 * 1000;
    expect(await token()).toBe("first");
    now = 3540 * 1000;
    expect(await token()).toBe("second");

    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
    );
    expect(calls[0]?.headers.get("metadata-flavor")).toBe("Google");
  });

  test("a refusal or an answer without a token is an error, and is asked again next time", async () => {
    const { fake } = metadataServer([
      { status: 503, body: {} },
      { status: 200, body: { expires_in: 3600 } },
      { status: 200, body: { access_token: "ok", expires_in: 3600 } },
    ]);
    const token = metadataAccessToken({ timeoutMs: 1000, fetch: fake });

    await expect(token()).rejects.toThrow("answered 503");
    await expect(token()).rejects.toThrow("no usable token");
    expect(await token()).toBe("ok");
  });
});

describe("Pub/Sub publisher against Google Cloud", () => {
  const event: OutboxEvent = {
    id: "7",
    type: "payment.paid",
    merchantId: "m1",
    aggregateType: "payment",
    aggregateId: "p1",
    createdAt: new Date("2026-12-02T10:00:00.000Z"),
    payload: {},
  };

  test("publishes with the account's token and never creates the topic", async () => {
    const calls: Array<{ method: string; url: string; authorization: string | null }> = [];
    const fake = (async (url: string | URL | Request, init: RequestInit = {}) => {
      calls.push({
        method: init.method ?? "GET",
        url: String(url),
        authorization: new Headers(init.headers).get("authorization"),
      });
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const publisher = createPubSubPublisher({
      baseUrl: PUBSUB_CLOUD_URL,
      projectId: "acme-pay-demo",
      topic: "acme-pay-payment-events",
      timeoutMs: 1000,
      accessToken: async () => "ya29.token",
      fetch: fake,
    });

    await publisher.publish(event);

    expect(calls).toEqual([
      {
        method: "POST",
        url: "https://pubsub.googleapis.com/v1/projects/acme-pay-demo/topics/acme-pay-payment-events:publish",
        authorization: "Bearer ya29.token",
      },
    ]);
  });

  test("a token that cannot be had fails the publish, so the event stays queued", async () => {
    const publisher = createPubSubPublisher({
      baseUrl: PUBSUB_CLOUD_URL,
      projectId: "acme-pay-demo",
      topic: "t-1",
      timeoutMs: 1000,
      accessToken: async () => {
        throw new Error("the metadata server answered 503");
      },
      fetch: (async () => new Response("{}")) as typeof fetch,
    });

    await expect(publisher.publish(event)).rejects.toThrow("metadata server");
  });
});

const CLOUD_SIGNING_KEY = Buffer.alloc(32, 7).toString("base64");

describe("worker configuration in the cloud", () => {
  const common = {
    DATABASE_URL: "postgres://acme_system:x@10.0.0.3/acme_pay",
    STRIPE_SECRET_KEY: "sk_test_local",
    WEBHOOK_SIGNING_KEY: CLOUD_SIGNING_KEY,
    PUBSUB_PROJECT_ID: "acme-pay-demo",
  };
  const cloud = {
    ...common,
    RUNTIME: "cloud",
    TASK_OIDC_AUDIENCE: AUDIENCE,
    TASK_OIDC_EMAIL: SCHEDULER,
  };

  test("starts with the scheduler's identity and no emulator", () => {
    const config = loadWorkerConfig(cloud);
    expect(config.PUBSUB_EMULATOR_HOST).toBeUndefined();
    expect(config.WORKER_TASK_TOKEN).toBeUndefined();
  });

  test("refuses a shared token or an emulator in the cloud", () => {
    expect(() =>
      loadWorkerConfig({
        ...common,
        RUNTIME: "cloud",
        WORKER_TASK_TOKEN: "a-task-token-of-24-characters",
      }),
    ).toThrow("WORKER_TASK_TOKEN");
    expect(() => loadWorkerConfig({ ...cloud, PUBSUB_EMULATOR_HOST: "pubsub:8085" })).toThrow(
      "PUBSUB_EMULATOR_HOST",
    );
  });

  test("needs the audience and the account together, over https", () => {
    expect(() => loadWorkerConfig({ ...cloud, TASK_OIDC_EMAIL: undefined })).toThrow(
      "TASK_OIDC_EMAIL",
    );
    expect(() =>
      loadWorkerConfig({ ...cloud, TASK_OIDC_AUDIENCE: "http://acme-pay-worker.run.app" }),
    ).toThrow("TASK_OIDC_AUDIENCE");
  });

  test("on the laptop needs the emulator and exactly one way to authorise tasks", () => {
    const local = { ...common, WORKER_TASK_TOKEN: "a-task-token-of-24-characters" };
    expect(() => loadWorkerConfig(local)).toThrow("PUBSUB_EMULATOR_HOST");
    expect(() => loadWorkerConfig({ ...common, PUBSUB_EMULATOR_HOST: "pubsub:8085" })).toThrow(
      "WORKER_TASK_TOKEN",
    );
    expect(loadWorkerConfig({ ...local, PUBSUB_EMULATOR_HOST: "pubsub:8085" }).RUNTIME).toBe(
      "local",
    );
  });
});

describe("webhook receiver in the cloud", () => {
  const receiver = {
    DATABASE_URL: "postgres://acme_webhook:x@10.0.0.3/acme_pay",
    STRIPE_WEBHOOK_SECRET: "whsec_unit_test_secret",
    RUNTIME: "cloud",
  };

  test("needs TLS to Redis", () => {
    expect(() => loadWebhooksConfig({ ...receiver, REDIS_URL: "redis://r:6379" })).toThrow(
      "REDIS_URL",
    );
    expect(loadWebhooksConfig({ ...receiver, REDIS_URL: "rediss://r:6380" }).RUNTIME).toBe("cloud");
  });
});

describe("the cloud cannot be switched off by a lost setting", () => {
  const cloud = {
    DATABASE_URL: "postgres://acme_system:x@10.0.0.3/acme_pay",
    STRIPE_SECRET_KEY: "sk_test_local",
    WEBHOOK_SIGNING_KEY: CLOUD_SIGNING_KEY,
    PUBSUB_PROJECT_ID: "acme-pay-demo",
    TASK_OIDC_AUDIENCE: AUDIENCE,
    TASK_OIDC_EMAIL: SCHEDULER,
  };

  test("on Cloud Run the cloud checks apply even without RUNTIME", () => {
    expect(loadWorkerConfig({ ...cloud, K_SERVICE: "acme-pay-worker" }).RUNTIME).toBe("cloud");
    expect(() =>
      loadWorkerConfig({
        ...cloud,
        K_SERVICE: "acme-pay-worker",
        TASK_OIDC_AUDIENCE: undefined,
        TASK_OIDC_EMAIL: undefined,
        WORKER_TASK_TOKEN: "a-task-token-of-24-characters",
        PUBSUB_EMULATOR_HOST: "pubsub:8085",
      }),
    ).toThrow("WORKER_TASK_TOKEN");
  });

  test("on Cloud Run RUNTIME=local is refused", () => {
    expect(() =>
      loadWorkerConfig({ ...cloud, K_SERVICE: "acme-pay-worker", RUNTIME: "local" }),
    ).toThrow("RUNTIME");
  });

  test("in the cloud the secret key goes to Stripe only, never to another address", () => {
    expect(() =>
      loadWorkerConfig({
        ...cloud,
        RUNTIME: "cloud",
        STRIPE_API_BASE_URL: "http://provider-simulator:8080",
      }),
    ).toThrow("STRIPE_API_BASE_URL");
  });
});

describe("the key outbound webhook secrets are derived from", () => {
  const common = {
    DATABASE_URL: "postgres://acme_system:x@10.0.0.3/acme_pay",
    STRIPE_SECRET_KEY: "sk_test_local",
    PUBSUB_PROJECT_ID: "acme-pay-demo",
    RUNTIME: "cloud",
    TASK_OIDC_AUDIENCE: AUDIENCE,
    TASK_OIDC_EMAIL: SCHEDULER,
  };

  test.each([
    ["the local key every checkout has", LOCAL_WEBHOOK_SIGNING_KEY],
    ["a key that is not base64 of 32 bytes", "x".repeat(40)],
    ["base64 of fewer than 32 bytes", Buffer.alloc(31, 7).toString("base64").padEnd(44, "A")],
    ["base64 that is not written the one way", ` ${CLOUD_SIGNING_KEY}`],
  ])("is refused in the cloud: %s", (_label, key) => {
    expect(() => loadWorkerConfig({ ...common, WEBHOOK_SIGNING_KEY: key })).toThrow(
      "WEBHOOK_SIGNING_KEY",
    );
  });

  test("is accepted in the cloud as 32 bytes of base64, and the local key is fine on a laptop", () => {
    expect(
      loadWorkerConfig({ ...common, WEBHOOK_SIGNING_KEY: CLOUD_SIGNING_KEY }).WEBHOOK_SIGNING_KEY,
    ).toBe(CLOUD_SIGNING_KEY);
    expect(
      loadWorkerConfig({
        DATABASE_URL: common.DATABASE_URL,
        STRIPE_SECRET_KEY: common.STRIPE_SECRET_KEY,
        PUBSUB_PROJECT_ID: common.PUBSUB_PROJECT_ID,
        WEBHOOK_SIGNING_KEY: LOCAL_WEBHOOK_SIGNING_KEY,
        WORKER_TASK_TOKEN: "a-task-token-of-24-characters",
        PUBSUB_EMULATOR_HOST: "pubsub:8085",
      }).RUNTIME,
    ).toBe("local");
  });

  test("is the one Compose gives the services on a laptop", () => {
    const compose = readFileSync(new URL("../../../docker-compose.yml", import.meta.url), "utf8");
    const defaults = [
      ...compose.matchAll(/WEBHOOK_SIGNING_KEY: \$\{WEBHOOK_SIGNING_KEY:-([^}]+)\}/g),
    ].map((match) => match[1]);

    expect(defaults.length).toBeGreaterThan(0);
    expect(new Set(defaults)).toEqual(new Set([LOCAL_WEBHOOK_SIGNING_KEY]));
  });
});

describe("the limits of a run of webhook deliveries", () => {
  const worker = {
    DATABASE_URL: "postgres://acme_system:x@localhost/acme_pay",
    STRIPE_SECRET_KEY: "sk_test_local",
    WEBHOOK_SIGNING_KEY: LOCAL_WEBHOOK_SIGNING_KEY,
    WORKER_TASK_TOKEN: "a-task-token-of-24-characters",
    PUBSUB_EMULATOR_HOST: "pubsub:8085",
    PUBSUB_PROJECT_ID: "acme-pay-local",
  };

  test("have defaults that keep a run shorter than the scheduler waits for it", () => {
    const config = loadWorkerConfig(worker);

    expect(config.WEBHOOK_BATCH_SIZE).toBe(100);
    expect(config.WEBHOOK_CONCURRENCY).toBe(3);
    expect(config.WEBHOOK_RUN_BUDGET_MS).toBe(15_000);
    expect(config.WEBHOOK_DELIVERY_TIMEOUT_MS).toBe(10_000);
    expect(config.WEBHOOK_MAX_ATTEMPTS).toBe(8);
    expect(config.WEBHOOK_RETRY_BASE_SECONDS).toBe(60);
    // A run lasts at most its budget plus one send's timeout, and the laptop's scheduler gives up on
    // a call after 30 s.
    expect(config.WEBHOOK_RUN_BUDGET_MS + config.WEBHOOK_DELIVERY_TIMEOUT_MS).toBeLessThan(30_000);
  });

  test.each([
    ["WEBHOOK_BATCH_SIZE", "0"],
    ["WEBHOOK_BATCH_SIZE", "501"],
    ["WEBHOOK_CONCURRENCY", "0"],
    ["WEBHOOK_CONCURRENCY", "21"],
    ["WEBHOOK_RUN_BUDGET_MS", "999"],
    ["WEBHOOK_RUN_BUDGET_MS", "120001"],
    ["WEBHOOK_DELIVERY_TIMEOUT_MS", "499"],
    ["WEBHOOK_DELIVERY_TIMEOUT_MS", "30001"],
    ["WEBHOOK_MAX_ATTEMPTS", "0"],
    ["WEBHOOK_MAX_ATTEMPTS", "21"],
    ["WEBHOOK_RETRY_BASE_SECONDS", "0"],
  ])("refuse %s=%s", (name, value) => {
    expect(() => loadWorkerConfig({ ...worker, [name]: value })).toThrow(name);
  });

  test("refuse a run that could outlast the scheduler's wait", () => {
    // 50 s of budget and a 10 s timeout: up to 60 s, and the cloud's scheduler gives up at 60.
    expect(() => loadWorkerConfig({ ...worker, WEBHOOK_RUN_BUDGET_MS: "50000" })).toThrow(
      "WEBHOOK_RUN_BUDGET_MS",
    );
    expect(
      loadWorkerConfig({ ...worker, WEBHOOK_RUN_BUDGET_MS: "45000" }).WEBHOOK_RUN_BUDGET_MS,
    ).toBe(45_000);
  });

  test("refuse more sends at once than connections in the pool", () => {
    expect(() =>
      loadWorkerConfig({ ...worker, DATABASE_POOL_MAX: "4", WEBHOOK_CONCURRENCY: "5" }),
    ).toThrow("WEBHOOK_CONCURRENCY");
    expect(
      loadWorkerConfig({ ...worker, DATABASE_POOL_MAX: "5", WEBHOOK_CONCURRENCY: "5" })
        .WEBHOOK_CONCURRENCY,
    ).toBe(5);
  });

  test("take a value inside the bounds", () => {
    const config = loadWorkerConfig({
      ...worker,
      WEBHOOK_BATCH_SIZE: "500",
      WEBHOOK_RUN_BUDGET_MS: "1000",
      WEBHOOK_MAX_ATTEMPTS: "20",
    });

    expect(config).toMatchObject({
      WEBHOOK_BATCH_SIZE: 500,
      WEBHOOK_RUN_BUDGET_MS: 1000,
      WEBHOOK_MAX_ATTEMPTS: 20,
    });
  });
});

describe("the limits of a run of e-mails", () => {
  const worker = {
    DATABASE_URL: "postgres://acme_system:x@localhost/acme_pay",
    STRIPE_SECRET_KEY: "sk_test_local",
    WEBHOOK_SIGNING_KEY: LOCAL_WEBHOOK_SIGNING_KEY,
    WORKER_TASK_TOKEN: "a-task-token-of-24-characters",
    PUBSUB_EMULATOR_HOST: "pubsub:8085",
    PUBSUB_PROJECT_ID: "acme-pay-local",
  };

  test("have defaults", () => {
    const config = loadWorkerConfig(worker);

    expect(config).toMatchObject({
      EMAIL_BATCH_SIZE: 50,
      EMAIL_RUN_BUDGET_MS: 15_000,
      EMAIL_MAX_ATTEMPTS: 5,
      EMAIL_RETRY_BASE_SECONDS: 30,
      EMAIL_SEND_TIMEOUT_MS: 10_000,
    });
  });

  test.each([
    ["EMAIL_BATCH_SIZE", "0"],
    ["EMAIL_BATCH_SIZE", "501"],
    ["EMAIL_RUN_BUDGET_MS", "999"],
    ["EMAIL_RUN_BUDGET_MS", "55001"],
    ["EMAIL_SEND_TIMEOUT_MS", "499"],
    ["EMAIL_SEND_TIMEOUT_MS", "30001"],
    ["EMAIL_MAX_ATTEMPTS", "0"],
    ["EMAIL_MAX_ATTEMPTS", "21"],
    ["EMAIL_RETRY_BASE_SECONDS", "0"],
  ])("refuse %s=%s", (name, value) => {
    expect(() => loadWorkerConfig({ ...worker, [name]: value })).toThrow(name);
  });

  test("refuse a run that could outlast the scheduler's wait", () => {
    expect(() => loadWorkerConfig({ ...worker, EMAIL_RUN_BUDGET_MS: "50000" })).toThrow(
      "EMAIL_RUN_BUDGET_MS",
    );
  });
});
