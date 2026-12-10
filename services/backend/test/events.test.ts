import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type PaymentProvider, ProviderRejectedError } from "../src/payments/provider.ts";
import { createStripeProvider } from "../src/payments/stripe.ts";
import { signWebhook, verifyWebhook } from "../src/payments/stripe-webhooks.ts";
import { canRefundTransition } from "../src/refunds/records.ts";
import { loadConfig } from "../src/shared/config.ts";
import { loadSimulatorConfig } from "../src/simulator/config.ts";
import { buildSimulatorServer } from "../src/simulator/server.ts";
import { createWebhookEmitter } from "../src/simulator/webhooks.ts";
import { loadWebhooksConfig } from "../src/webhooks/config.ts";
import { backoffSeconds } from "../src/worker/backoff.ts";
import { loadWorkerConfig } from "../src/worker/config.ts";
import type { OutboxEvent } from "../src/worker/outbox.ts";
import { createPubSubPublisher } from "../src/worker/pubsub.ts";

const SECRET = "whsec_unit_test_secret";
const TOLERANCE_SECONDS = 300;
const NOW = new Date("2026-11-16T12:00:00Z");

function eventBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: "evt_1",
    object: "event",
    type: "checkout.session.completed",
    created: 1_794_000_000,
    livemode: false,
    data: {
      object: {
        id: "cs_test_abc",
        object: "checkout.session",
        livemode: false,
        status: "complete",
        payment_status: "paid",
        amount_total: 1050,
        currency: "eur",
        customer_details: { email: "customer@example.com" },
      },
    },
    ...overrides,
  });
}

function verify(body: string, header: string | undefined, now = NOW) {
  return verifyWebhook(Buffer.from(body), header, SECRET, TOLERANCE_SECONDS, now);
}

describe("webhook signature", () => {
  test("accepts a body signed with the secret and reads the event", () => {
    const body = eventBody();

    const result = verify(body, signWebhook(body, SECRET, NOW));

    expect(result).toMatchObject({
      kind: "verified",
      event: { id: "evt_1", type: "checkout.session.completed" },
    });
  });

  test("keeps the fields it acts on and drops the customer's details", () => {
    const body = eventBody();

    const result = verify(body, signWebhook(body, SECRET, NOW));

    expect(result.kind === "verified" && result.event.payload.object).toEqual({
      id: "cs_test_abc",
      object: "checkout.session",
      livemode: false,
      status: "complete",
      payment_status: "paid",
      amount_total: 1050,
      currency: "eur",
      payment_intent: null,
      metadata: { payment_id: null },
    });
  });

  test("keeps a dispute's id, status and amount and drops the evidence the customer's details sit in", () => {
    const body = eventBody({
      type: "charge.dispute.created",
      data: {
        object: {
          id: "dp_1",
          object: "dispute",
          status: "needs_response",
          amount: 1050,
          currency: "eur",
          reason: "fraudulent",
          payment_intent: "pi_1",
          evidence: { customer_name: "A Customer", customer_email_address: "customer@example.com" },
          evidence_details: { due_by: 1_800_000_000 },
          charge: "ch_1",
        },
      },
    });

    const result = verify(body, signWebhook(body, SECRET, NOW));

    expect(result.kind === "verified" && result.event.payload.object).toEqual({
      id: "dp_1",
      object: "dispute",
      status: "needs_response",
      amount: 1050,
      currency: "eur",
      reason: "fraudulent",
      payment_intent: "pi_1",
    });
  });

  test("reads a dispute whose id begins du_, the way the real sandbox sends it", () => {
    const body = eventBody({
      type: "charge.dispute.created",
      data: {
        object: {
          id: "du_1UlDP8PUkMwW2RO4Tdi7zFnK",
          object: "dispute",
          status: "needs_response",
          amount: 2000,
          currency: "eur",
          reason: "fraudulent",
          payment_intent: "pi_3UlDP7PUkMwW2RO42J9A1ZaF",
          evidence_details: { due_by: 1_797_638_399 },
        },
      },
    });

    const result = verify(body, signWebhook(body, SECRET, NOW));

    expect(result.kind === "verified" && result.event.payload.object).toMatchObject({
      id: "du_1UlDP8PUkMwW2RO4Tdi7zFnK",
      status: "needs_response",
      amount: 2000,
    });
  });

  test("keeps only id and kind of an object it does not act on", () => {
    const body = eventBody({
      type: "customer.created",
      data: { object: { id: "cus_1", object: "customer", email: "customer@example.com" } },
    });

    const result = verify(body, signWebhook(body, SECRET, NOW));

    expect(result.kind === "verified" && result.event.payload.object).toEqual({
      id: "cus_1",
      object: "customer",
    });
  });

  test.each([
    ["no header", () => undefined],
    ["a header that is not a signature", () => "not-a-signature"],
    [
      "a signature made with another secret",
      (body: string) => signWebhook(body, "whsec_other_secret", NOW),
    ],
    ["a signature for another body", () => signWebhook(eventBody({ id: "evt_2" }), SECRET, NOW)],
  ])("refuses %s", (_case, header) => {
    const body = eventBody();

    expect(verify(body, header(body))).toEqual({ kind: "invalid_signature" });
  });

  test("refuses a signature older than the tolerance, and accepts one just inside it", () => {
    const body = eventBody();
    const header = signWebhook(body, SECRET, NOW);
    const secondsLater = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

    expect(verify(body, header, secondsLater(TOLERANCE_SECONDS)).kind).toBe("verified");
    expect(verify(body, header, secondsLater(TOLERANCE_SECONDS + 1))).toEqual({
      kind: "invalid_signature",
    });
  });

  test("refuses a genuine event from live mode", () => {
    const body = eventBody({ livemode: true });

    expect(verify(body, signWebhook(body, SECRET, NOW))).toEqual({ kind: "live_mode" });
  });

  test.each([
    ["is not JSON", "not json"],
    ["has no event id", JSON.stringify({ object: "event", type: "x" })],
    ["has an id that is not an event id", eventBody({ id: "cs_test_abc" })],
  ])("refuses a signed body that %s", (_case, body) => {
    expect(verify(body, signWebhook(body, SECRET, NOW))).toEqual({ kind: "invalid_event" });
  });
});

describe("retry backoff", () => {
  test("starts at the base and doubles with every attempt", () => {
    expect([1, 2, 3, 4].map((attempts) => backoffSeconds(30, attempts))).toEqual([
      30, 60, 120, 240,
    ]);
  });

  test("is capped at one hour, however many attempts", () => {
    expect(backoffSeconds(30, 12)).toBe(3600);
    expect(backoffSeconds(30, 1000)).toBe(3600);
  });
});

describe("refund states", () => {
  test.each([
    ["created", "pending", true],
    ["created", "succeeded", true],
    ["created", "failed", true],
    ["pending", "succeeded", true],
    ["pending", "failed", true],
    ["succeeded", "failed", false],
    ["failed", "succeeded", false],
    ["pending", "created", false],
  ] as const)("%s to %s: %s", (from, to, allowed) => {
    expect(canRefundTransition(from, to)).toBe(allowed);
  });
});

describe("Pub/Sub publisher", () => {
  const event: OutboxEvent = {
    id: "42",
    type: "payment.paid",
    merchantId: "m1",
    aggregateType: "payment",
    aggregateId: "p1",
    createdAt: NOW,
    payload: { amount_minor: 1050 },
  };

  function recordingFetch(statuses: number[]) {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const fake = (async (url: string | URL | Request, init: RequestInit = {}) => {
      calls.push({
        url: String(url),
        method: init.method ?? "GET",
        body: JSON.parse(String(init.body ?? "null")),
      });
      return new Response("{}", { status: statuses.shift() ?? 200 });
    }) as typeof fetch;
    return { fake, calls };
  }

  function publisherWith(fake: typeof fetch) {
    return createPubSubPublisher({
      baseUrl: "http://pubsub:8085/",
      projectId: "acme-pay-local",
      topic: "payment-events",
      timeoutMs: 1000,
      fetch: fake,
    });
  }

  test("creates the topic once, then publishes the event with its id as an attribute", async () => {
    const { fake, calls } = recordingFetch([200, 200, 200]);
    const publisher = publisherWith(fake);

    await publisher.publish(event);
    await publisher.publish(event);

    const topic = "http://pubsub:8085/v1/projects/acme-pay-local/topics/payment-events";
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `PUT ${topic}`,
      `POST ${topic}:publish`,
      `POST ${topic}:publish`,
    ]);
    const published = calls[1]?.body as
      | { messages: Array<{ data: string; attributes: unknown }> }
      | undefined;
    const message = published?.messages[0];
    expect(message?.attributes).toEqual({ event_id: "42", event_type: "payment.paid" });
    expect(JSON.parse(Buffer.from(message?.data ?? "", "base64").toString("utf8"))).toEqual({
      id: "42",
      type: "payment.paid",
      merchant_id: "m1",
      aggregate_type: "payment",
      aggregate_id: "p1",
      created_at: "2026-11-16T12:00:00.000Z",
      data: { amount_minor: 1050 },
    });
  });

  test("a topic that already exists is not an error", async () => {
    const { fake } = recordingFetch([409, 200]);

    await expect(publisherWith(fake).publish(event)).resolves.toBeUndefined();
  });

  test("a refused publish rejects, so the event stays queued", async () => {
    const { fake } = recordingFetch([200, 503]);

    await expect(publisherWith(fake).publish(event)).rejects.toThrow("publishing answered 503");
  });

  test("a topic that could not be created is tried again on the next publish", async () => {
    const { fake, calls } = recordingFetch([500, 200, 200]);
    const publisher = publisherWith(fake);

    await expect(publisher.publish(event)).rejects.toThrow("creating the topic answered 500");
    await publisher.publish(event);

    expect(calls.map((call) => call.method)).toEqual(["PUT", "PUT", "POST"]);
  });

  test("a topic that vanished (404 on publish) is recreated on the next publish", async () => {
    const { fake, calls } = recordingFetch([200, 404, 200, 200]);
    const publisher = publisherWith(fake);

    await expect(publisher.publish(event)).rejects.toThrow("publishing answered 404");
    await publisher.publish(event);

    // PUT (topic), POST (404), then PUT again (recreate), POST (ok).
    expect(calls.map((call) => call.method)).toEqual(["PUT", "POST", "PUT", "POST"]);
  });
});

describe("simulator notifications", () => {
  function capture() {
    const sent: Array<{ type: string; signature: string; body: string }> = [];
    const fake = (async (_url: string | URL | Request, init: RequestInit = {}) => {
      const body = String(init.body);
      sent.push({
        type: JSON.parse(body).type,
        signature: new Headers(init.headers).get("stripe-signature") ?? "",
        body,
      });
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    return { fake, sent };
  }
  const target = { url: "http://webhooks.test/webhooks/stripe", secret: SECRET };

  test("are signed so that the receiver's own check accepts them", async () => {
    const { fake, sent } = capture();

    await createWebhookEmitter(target, fake).emit("checkout.session.expired", { id: "cs_test_1" });

    const delivered = sent[0];
    expect(
      verifyWebhook(
        Buffer.from(delivered?.body ?? ""),
        delivered?.signature,
        SECRET,
        TOLERANCE_SECONDS,
      ).kind,
    ).toBe("verified");
  });

  test("can be duplicated, held back and released in reverse", async () => {
    const { fake, sent } = capture();
    const emitter = createWebhookEmitter(target, fake);
    emitter.configure({ mode: "held", duplicates: 1, delayMs: 0 });

    await emitter.emit("first", {});
    await emitter.emit("second", {});
    const heldBeforeFlush = emitter.heldCount();
    const deliveries = await emitter.flush("reversed");

    expect(heldBeforeFlush).toBe(2);
    expect(sent.map((delivery) => delivery.type)).toEqual(["second", "second", "first", "first"]);
    expect(deliveries).toHaveLength(4);
    expect(emitter.heldCount()).toBe(0);
  });

  test("are not sent at all when no receiver is configured", async () => {
    const { fake, sent } = capture();

    await createWebhookEmitter(undefined, fake).emit("checkout.session.expired", {});

    expect(sent).toEqual([]);
  });
});

describe("refunds through the Stripe client, against the simulator", () => {
  let simulator: FastifyInstance;
  let simulatorUrl: string;
  let provider: PaymentProvider;

  async function paidSession(amountMinor: number): Promise<string> {
    const payment = await provider.createPayment({
      idempotencyKey: crypto.randomUUID(),
      paymentId: crypto.randomUUID(),
      amountMinor,
      currency: "EUR",
      description: "Order",
      redirectUrl: "https://dashboard.example.com/payments/1",
    });
    await fetch(`${simulatorUrl}/simulate/payments/${payment.id}/status`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer sk_test_unit" },
      body: JSON.stringify({ status: "paid" }),
    });
    return payment.id;
  }

  const refundOf = (providerPaymentId: string, amountMinor: number, refundId: string) => ({
    idempotencyKey: `refund:${refundId}`,
    providerPaymentId,
    amountMinor,
    reason: undefined,
    refundId,
    paymentId: "0d3f6f0a-1c64-4f0e-9a43-0c3a1f1b2c3d",
  });

  beforeAll(async () => {
    simulator = buildSimulatorServer(loadConfig({ NODE_ENV: "test" }));
    simulatorUrl = await simulator.listen({ host: "127.0.0.1", port: 0 });
    provider = createStripeProvider({
      secretKey: "sk_test_unit",
      baseUrl: simulatorUrl,
      timeoutMs: 5000,
      maxRetries: 0,
    });
  });

  afterAll(async () => {
    await simulator.close();
  });

  test("a refund is created, read back and found by the id we sent along", async () => {
    const session = await paidSession(1050);

    const created = await provider.createRefund(refundOf(session, 400, "refund-a"));
    const fetched = await provider.getRefund(created.id);
    const found = await provider.findRefund(session, "refund-a");

    expect(created).toMatchObject({ status: "succeeded", amountMinor: 400, currency: "EUR" });
    expect(created.id).toMatch(/^re_/);
    expect(fetched).toEqual(created);
    expect(found).toEqual(created);
  });

  test("the same idempotency key returns the same refund", async () => {
    const session = await paidSession(1050);

    const first = await provider.createRefund(refundOf(session, 400, "refund-b"));
    const second = await provider.createRefund(refundOf(session, 400, "refund-b"));

    expect(second.id).toBe(first.id);
  });

  test("a refund the provider never received is not found", async () => {
    const session = await paidSession(1050);

    expect(await provider.findRefund(session, "never-sent")).toBeUndefined();
  });

  test("a refund beyond the payment is a refusal, not an outage", async () => {
    const session = await paidSession(1050);

    await expect(provider.createRefund(refundOf(session, 2000, "refund-c"))).rejects.toBeInstanceOf(
      ProviderRejectedError,
    );
  });

  test("a payment nobody paid has nothing to refund", async () => {
    const unpaid = await provider.createPayment({
      idempotencyKey: crypto.randomUUID(),
      paymentId: crypto.randomUUID(),
      amountMinor: 500,
      currency: "EUR",
      description: "Order",
      redirectUrl: "https://dashboard.example.com/payments/1",
    });

    await expect(
      provider.createRefund(refundOf(unpaid.id, 100, "refund-d")),
    ).rejects.toBeInstanceOf(ProviderRejectedError);
  });

  test.each(["re", "pi_123", "../v1/charges", ""])(
    "never sends %j to the provider as a refund id",
    async (id) => {
      await expect(provider.getRefund(id)).rejects.toBeInstanceOf(ProviderRejectedError);
    },
  );
});

describe("configuration of the event services", () => {
  const database = { DATABASE_URL: "postgres://acme_system:x@localhost/acme_pay" };
  const worker = {
    ...database,
    STRIPE_SECRET_KEY: "sk_test_local",
    WEBHOOK_SIGNING_KEY: "local-test-webhook-signing-key-0123456789",
    WORKER_TASK_TOKEN: "a-task-token-of-24-characters",
    PUBSUB_EMULATOR_HOST: "pubsub:8085",
    PUBSUB_PROJECT_ID: "acme-pay-local",
  };

  const webhooks = { ...database, REDIS_URL: "redis://redis:6379" };

  test("the webhook receiver does not start without a signing secret", () => {
    expect(() => loadWebhooksConfig(webhooks)).toThrow("STRIPE_WEBHOOK_SECRET");
    expect(() => loadWebhooksConfig({ ...webhooks, STRIPE_WEBHOOK_SECRET: "secret" })).toThrow(
      "STRIPE_WEBHOOK_SECRET",
    );
    expect(
      loadWebhooksConfig({ ...webhooks, STRIPE_WEBHOOK_SECRET: SECRET }).WEBHOOK_TOLERANCE_SECONDS,
    ).toBe(300);
  });

  test("the webhook receiver does not start without somewhere to count requests", () => {
    const withSecret = { ...database, STRIPE_WEBHOOK_SECRET: SECRET };

    expect(() => loadWebhooksConfig(withSecret)).toThrow("REDIS_URL");
    expect(() => loadWebhooksConfig({ ...withSecret, REDIS_URL: "http://redis:6379" })).toThrow(
      "REDIS_URL",
    );
    expect(
      loadWebhooksConfig({ ...withSecret, REDIS_URL: "rediss://default:x@host:6379" }).REDIS_URL,
    ).toBe("rediss://default:x@host:6379");
  });

  test("the worker does not start without a task token of some length", () => {
    expect(() => loadWorkerConfig({ ...worker, WORKER_TASK_TOKEN: "short" })).toThrow(
      "WORKER_TASK_TOKEN",
    );
    expect(loadWorkerConfig(worker).RECONCILE_ORPHAN_AFTER_SECONDS).toBe(2400);
  });

  test("the worker deletes a bounded batch of old rows a run, a thousand unless told otherwise", () => {
    expect(loadWorkerConfig(worker).RETENTION_BATCH_SIZE).toBe(1000);
    expect(loadWorkerConfig({ ...worker, RETENTION_BATCH_SIZE: "50" }).RETENTION_BATCH_SIZE).toBe(
      50,
    );
    expect(() => loadWorkerConfig({ ...worker, RETENTION_BATCH_SIZE: "0" })).toThrow(
      "RETENTION_BATCH_SIZE",
    );
    expect(() => loadWorkerConfig({ ...worker, RETENTION_BATCH_SIZE: "5001" })).toThrow(
      "RETENTION_BATCH_SIZE",
    );
  });

  test("the worker refuses a live key", () => {
    expect(() => loadWorkerConfig({ ...worker, STRIPE_SECRET_KEY: "sk_live_abc" })).toThrow(
      "STRIPE_SECRET_KEY",
    );
  });

  test("the worker refuses ages short enough to race the API or a payable checkout page", () => {
    expect(() => loadWorkerConfig({ ...worker, RECONCILE_ORPHAN_AFTER_SECONDS: "600" })).toThrow(
      "RECONCILE_ORPHAN_AFTER_SECONDS",
    );
    expect(() => loadWorkerConfig({ ...worker, RECONCILE_REFUND_AFTER_SECONDS: "60" })).toThrow(
      "RECONCILE_REFUND_AFTER_SECONDS",
    );
  });

  test("the refund window must cover the worst-case provider call, not just the floor", () => {
    // 300s clears the fixed floor but not a 30s timeout: 120 + 2*(3*30) + 30 = 330.
    expect(() =>
      loadWorkerConfig({
        ...worker,
        PROVIDER_TIMEOUT_MS: "30000",
        RECONCILE_REFUND_AFTER_SECONDS: "300",
      }),
    ).toThrow("RECONCILE_REFUND_AFTER_SECONDS");
    // Raising the window to cover it is accepted.
    expect(
      loadWorkerConfig({
        ...worker,
        PROVIDER_TIMEOUT_MS: "30000",
        RECONCILE_REFUND_AFTER_SECONDS: "330",
      }).RECONCILE_REFUND_AFTER_SECONDS,
    ).toBe(330);
    // The default 300s is safe at the default 10s timeout: 120 + 2*(3*10) + 30 = 210.
    expect(loadWorkerConfig(worker).RECONCILE_REFUND_AFTER_SECONDS).toBe(300);
  });

  test("the emulator's address is a local one, never Google Cloud's", () => {
    expect(() =>
      loadWorkerConfig({ ...worker, PUBSUB_EMULATOR_HOST: "pubsub.googleapis.com:443" }),
    ).toThrow("PUBSUB_EMULATOR_HOST");
  });

  test("the simulator needs a webhook address and secret together", () => {
    expect(() =>
      loadSimulatorConfig({ WEBHOOK_URL: "http://webhooks:8080/webhooks/stripe" }),
    ).toThrow("WEBHOOK_SECRET");
    expect(loadSimulatorConfig({}).WEBHOOK_URL).toBeUndefined();
  });
});
