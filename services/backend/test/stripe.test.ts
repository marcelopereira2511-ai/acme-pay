import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  type CreateProviderPayment,
  type PaymentProvider,
  ProviderRejectedError,
  ProviderUnavailableError,
} from "../src/payments/provider.ts";
import { createStripeProvider } from "../src/payments/stripe.ts";
import { loadConfig } from "../src/shared/config.ts";
import { buildSimulatorServer } from "../src/simulator/server.ts";

const input: CreateProviderPayment = {
  idempotencyKey: "payment-1:0",
  paymentId: "0d3f6f0a-1c64-4f0e-9a43-0c3a1f1b2c3d",
  amountMinor: 1050,
  currency: "EUR",
  description: "Order 1001",
  redirectUrl: "https://dashboard.example.com/payments/1",
};

interface RecordedRequest {
  url: string;
  method: string;
  headers: Headers;
  body: URLSearchParams;
}

/** A fetch that answers from a script, and records what it was asked. */
function scriptedFetch(responses: Array<Response | Error>): {
  fetch: typeof fetch;
  requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const fake = (async (url: string | URL | Request, init: RequestInit = {}) => {
    requests.push({
      url: String(url),
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      body: new URLSearchParams(typeof init.body === "string" ? init.body : ""),
    });
    const next = responses.shift();
    if (next === undefined) {
      throw new Error("scripted fetch ran out of responses");
    }
    if (next instanceof Error) {
      throw next;
    }
    return next;
  }) as typeof fetch;
  return { fetch: fake, requests };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "request-id": "req_test" },
  });
}

function session(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "cs_test_abc123",
    object: "checkout.session",
    livemode: false,
    status: "open",
    payment_status: "unpaid",
    amount_total: 1050,
    currency: "eur",
    url: "https://checkout.stripe.com/c/pay/cs_test_abc123",
    ...overrides,
  };
}

function stripeError(
  status: number,
  type: string,
  options: { param?: string; replayed?: boolean } = {},
): Response {
  const response = json({ error: { type, message: "simulated", param: options.param } }, status);
  if (options.replayed) {
    response.headers.set("idempotent-replayed", "true");
  }
  return response;
}

function providerWith(fake: typeof fetch): PaymentProvider {
  return createStripeProvider({
    secretKey: "sk_test_unit",
    baseUrl: undefined,
    timeoutMs: 1000,
    maxRetries: 0,
    fetch: fake,
  });
}

describe("Stripe client against the simulator", () => {
  let simulator: FastifyInstance;
  let provider: PaymentProvider;

  beforeAll(async () => {
    simulator = buildSimulatorServer(loadConfig({ NODE_ENV: "test" }));
    const baseUrl = await simulator.listen({ host: "127.0.0.1", port: 0 });
    provider = createStripeProvider({
      secretKey: "sk_test_unit",
      baseUrl,
      timeoutMs: 5000,
      maxRetries: 0,
    });
  });

  afterAll(async () => {
    await simulator.close();
  });

  test("creates a payment and reads it back with the same amount", async () => {
    const created = await provider.createPayment(input);

    const fetched = await provider.getPayment(created.id);

    expect(created).toMatchObject({ status: "open", amountMinor: 1050, currency: "EUR" });
    expect(created.id).toMatch(/^cs_test_/);
    expect(created.checkoutUrl).toContain(created.id);
    expect(fetched).toEqual(created);
  });

  test("the same idempotency key returns the same provider payment", async () => {
    const key = { ...input, idempotencyKey: "same-key-twice" };

    const first = await provider.createPayment(key);
    const second = await provider.createPayment(key);

    expect(second.id).toBe(first.id);
  });

  test("an unknown payment is a rejection, not an outage", async () => {
    await expect(provider.getPayment("cs_test_doesnotexist")).rejects.toBeInstanceOf(
      ProviderRejectedError,
    );
  });
});

describe("Stripe client: what it sends", () => {
  test("a Checkout Session in payment mode, with the amount in minor units and our id", async () => {
    const { fetch: fake, requests } = scriptedFetch([json(session())]);

    await providerWith(fake).createPayment(input);

    const request = requests[0];
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect(request?.headers.get("authorization")).toBe("Bearer sk_test_unit");
    expect(request?.headers.get("idempotency-key")).toBe(input.idempotencyKey);
    expect(Object.fromEntries(request?.body ?? [])).toMatchObject({
      mode: "payment",
      "line_items[0][price_data][currency]": "eur",
      "line_items[0][price_data][unit_amount]": "1050",
      "line_items[0][price_data][product_data][name]": "Order 1001",
      "line_items[0][quantity]": "1",
      client_reference_id: input.paymentId,
      "metadata[payment_id]": input.paymentId,
      success_url: input.redirectUrl,
    });
  });
});

describe("Stripe client: how it reads a session", () => {
  test.each([
    ["open and unpaid", { status: "open", payment_status: "unpaid" }, "open"],
    ["complete and paid", { status: "complete", payment_status: "paid" }, "paid"],
    [
      "complete with nothing to pay",
      { status: "complete", payment_status: "no_payment_required" },
      "paid",
    ],
    ["complete but not yet settled", { status: "complete", payment_status: "unpaid" }, "pending"],
    ["expired", { status: "expired", payment_status: "unpaid", url: null }, "expired"],
  ])("a session that is %s is %s", async (_case, fields, expected) => {
    const { fetch: fake } = scriptedFetch([json(session(fields))]);

    const payment = await providerWith(fake).getPayment("cs_test_abc123");

    expect(payment.status).toBe(expected);
  });

  test.each([
    ["from live mode", { livemode: true }],
    ["with a live-mode id", { id: "cs_live_abc123" }],
    ["with an unknown status", { status: "settled" }],
    ["with a fractional amount", { amount_total: 10.5 }],
    ["in a currency it does not handle", { currency: "usd" }],
    ["with a javascript: checkout link", { url: "javascript:alert(document.cookie)" }],
    ["with a plain http checkout link", { url: "http://checkout.stripe.com/c/pay/x" }],
  ])("refuses a session %s", async (_case, overrides) => {
    const { fetch: fake } = scriptedFetch([json(session(overrides))]);

    const attempt = providerWith(fake).getPayment("cs_test_abc123");

    await expect(attempt).rejects.toBeInstanceOf(ProviderUnavailableError);
  });

  test.each(["cs_live_abc123", "cs_test_x/../../v1/refunds", "tr_abc123", ""])(
    "never sends %j to the provider as an id",
    async (id) => {
      const { fetch: fake, requests } = scriptedFetch([]);

      const attempt = providerWith(fake).getPayment(id);

      await expect(attempt).rejects.toBeInstanceOf(ProviderRejectedError);
      expect(requests).toHaveLength(0);
    },
  );
});

describe("Stripe client: how it reads a failure", () => {
  test("invalid parameters on create are a refusal of the payment", async () => {
    const { fetch: fake } = scriptedFetch([
      stripeError(400, "invalid_request_error", {
        param: "line_items[0][price_data][unit_amount]",
      }),
    ]);

    const attempt = providerWith(fake).createPayment(input);

    await expect(attempt).rejects.toBeInstanceOf(ProviderRejectedError);
  });

  test.each([
    [401, "invalid_request_error"],
    [403, "invalid_request_error"],
    [404, "invalid_request_error"],
    [429, "rate_limit_error"],
  ])(
    "a %i on create is our problem, not a refusal, and the same key can be used again",
    async (status, type) => {
      const { fetch: fake } = scriptedFetch([stripeError(status, type)]);

      const error = await providerWith(fake)
        .createPayment(input)
        .catch((caught: unknown) => caught);

      // Recording this as a refusal would mark the payment failed for good,
      // even after the API key is fixed.
      expect(error).toBeInstanceOf(ProviderUnavailableError);
      expect((error as ProviderUnavailableError).needsNewIdempotencyKey).toBe(false);
    },
  );

  test("a replayed stored 500 needs a new idempotency key next time", async () => {
    const { fetch: fake } = scriptedFetch([stripeError(500, "api_error", { replayed: true })]);

    const error = await providerWith(fake)
      .createPayment(input)
      .catch((caught: unknown) => caught);

    // Stripe confirmed it stored this failure: the same key can never succeed.
    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect((error as ProviderUnavailableError).needsNewIdempotencyKey).toBe(true);
  });

  test.each([500, 502, 503])(
    "a %i that is not a confirmed replay keeps the same key",
    async (status) => {
      const { fetch: fake } = scriptedFetch([stripeError(status, "api_error")]);

      const error = await providerWith(fake)
        .createPayment(input)
        .catch((caught: unknown) => caught);

      // A gateway error is not a stored Stripe response. Bumping the key here
      // could create a second payable session.
      expect(error).toBeInstanceOf(ProviderUnavailableError);
      expect((error as ProviderUnavailableError).needsNewIdempotencyKey).toBe(false);
    },
  );

  test("a 400 that does not blame the request keeps the payment alive", async () => {
    const { fetch: fake } = scriptedFetch([stripeError(400, "invalid_request_error")]);

    const error = await providerWith(fake)
      .createPayment(input)
      .catch((caught: unknown) => caught);

    // An account or configuration problem must not fail the payment for good.
    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect((error as ProviderUnavailableError).needsNewIdempotencyKey).toBe(false);
  });

  test("the session is created with an expiry, so an orphan lapses on its own", async () => {
    const { fetch: fake, requests } = scriptedFetch([json(session())]);
    const before = Math.floor(Date.now() / 1000);

    await providerWith(fake).createPayment(input);

    const expiresAt = Number(requests[0]?.body.get("expires_at"));
    expect(expiresAt).toBeGreaterThanOrEqual(before + 29 * 60);
    expect(expiresAt).toBeLessThanOrEqual(before + 31 * 60);
  });

  test("no answer at all keeps the same key, because the payment may have been created", async () => {
    const { fetch: fake } = scriptedFetch([new Error("connection reset")]);

    const error = await providerWith(fake)
      .createPayment(input)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect((error as ProviderUnavailableError).needsNewIdempotencyKey).toBe(false);
  });
});

function dispute(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "dp_abc123",
    object: "dispute",
    status: "needs_response",
    amount: 1050,
    currency: "eur",
    reason: "fraudulent",
    payment_intent: "pi_abc123",
    evidence_details: { due_by: 1_800_000_000 },
    evidence: { customer_name: "A Customer" },
    ...overrides,
  };
}

function sessionList(...sessions: Array<Record<string, unknown>>): Record<string, unknown> {
  return { object: "list", url: "/v1/checkout/sessions", has_more: false, data: sessions };
}

describe("Stripe client: how it reads a dispute", () => {
  test("reads the id Stripe really gives a dispute (du_), seen at the real sandbox on 2026-12-10", async () => {
    const { fetch: fake } = scriptedFetch([
      json(dispute({ id: "du_1UlDP8PUkMwW2RO4Tdi7zFnK" })),
      json(sessionList(session({ id: "cs_test_ours", payment_intent: "pi_abc123" }))),
    ]);

    const read = await providerWith(fake).getDispute("du_1UlDP8PUkMwW2RO4Tdi7zFnK");

    expect(read.id).toBe("du_1UlDP8PUkMwW2RO4Tdi7zFnK");
  });

  test("reads the dispute and finds our payment through its payment intent", async () => {
    const { fetch: fake, requests } = scriptedFetch([
      json(dispute()),
      json(sessionList(session({ id: "cs_test_ours", payment_intent: "pi_abc123" }))),
    ]);

    const read = await providerWith(fake).getDispute("dp_abc123");

    expect(read).toEqual({
      id: "dp_abc123",
      status: "needs_response",
      amountMinor: 1050,
      currency: "EUR",
      reason: "fraudulent",
      providerPaymentId: "cs_test_ours",
      evidenceDueBy: new Date(1_800_000_000 * 1000),
    });
    expect(requests[1]?.url).toContain("/v1/checkout/sessions");
    expect(requests[1]?.url).toContain("payment_intent=pi_abc123");
  });

  test("a dispute whose payment intent has no session of ours has no payment", async () => {
    const { fetch: fake } = scriptedFetch([json(dispute()), json(sessionList())]);

    const read = await providerWith(fake).getDispute("dp_abc123");

    expect(read.providerPaymentId).toBeUndefined();
  });

  test("a dispute with no payment intent is not looked up in the sessions", async () => {
    const { fetch: fake, requests } = scriptedFetch([json(dispute({ payment_intent: null }))]);

    const read = await providerWith(fake).getDispute("dp_abc123");

    expect(read.providerPaymentId).toBeUndefined();
    expect(requests).toHaveLength(1);
  });

  test("an id that is not a dispute's is refused before anything is sent", async () => {
    const { fetch: fake, requests } = scriptedFetch([]);

    const error = await providerWith(fake)
      .getDispute("re_abc123")
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderRejectedError);
    expect(requests).toHaveLength(0);
  });

  test("an unknown dispute is a rejection, not an outage", async () => {
    const { fetch: fake } = scriptedFetch([stripeError(404, "invalid_request_error")]);

    const error = await providerWith(fake)
      .getDispute("dp_missing")
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderRejectedError);
  });

  test("a dispute in a shape we do not know is an outage, never a guess", async () => {
    const { fetch: fake } = scriptedFetch([json(dispute({ status: "something_new" }))]);

    const error = await providerWith(fake)
      .getDispute("dp_abc123")
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderUnavailableError);
  });

  test("a dispute in another currency is not one of ours to book", async () => {
    const { fetch: fake } = scriptedFetch([json(dispute({ currency: "usd" }))]);

    const error = await providerWith(fake)
      .getDispute("dp_abc123")
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderUnavailableError);
  });
});
