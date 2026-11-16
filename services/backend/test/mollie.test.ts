import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createMollieProvider } from "../src/payments/mollie.ts";
import {
  type CreateProviderPayment,
  type PaymentProvider,
  ProviderRejectedError,
  ProviderUnavailableError,
} from "../src/payments/provider.ts";
import { loadConfig } from "../src/shared/config.ts";
import { buildSimulatorServer } from "../src/simulator/server.ts";

const noSleep = async (): Promise<void> => {};

const input: CreateProviderPayment = {
  idempotencyKey: "0d3f6f0a-1c64-4f0e-9a43-0c3a1f1b2c3d",
  paymentId: "0d3f6f0a-1c64-4f0e-9a43-0c3a1f1b2c3d",
  amountMinor: 1050,
  currency: "EUR",
  description: "Order 1001",
  redirectUrl: "https://dashboard.example.com/payments/1",
  webhookUrl: undefined,
};

/** A fetch that answers from a script, and records what it was asked. */
function scriptedFetch(responses: Array<Response | Error>): {
  fetch: typeof fetch;
  requests: Array<{ url: string; init: RequestInit }>;
} {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const fake = (async (url: string | URL | Request, init: RequestInit = {}) => {
    requests.push({ url: String(url), init });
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

function paymentBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: "tr_abc123",
    status: "open",
    amount: { currency: "EUR", value: "10.50" },
    _links: { checkout: { href: "https://www.mollie.com/checkout/abc" } },
    ...overrides,
  });
}

function providerWith(fake: typeof fetch): PaymentProvider {
  return createMollieProvider({
    apiKey: "test_unit",
    baseUrl: "https://provider.example.com/v2/",
    timeoutMs: 1000,
    fetch: fake,
    sleep: noSleep,
  });
}

describe("Mollie client against the simulator", () => {
  let simulator: FastifyInstance;
  let provider: PaymentProvider;

  beforeAll(async () => {
    simulator = buildSimulatorServer(loadConfig({ NODE_ENV: "test" }));
    const url = await simulator.listen({ host: "127.0.0.1", port: 0 });
    provider = createMollieProvider({
      apiKey: "test_unit",
      baseUrl: `${url}/v2`,
      timeoutMs: 5000,
      sleep: noSleep,
    });
  });

  afterAll(async () => {
    await simulator.close();
  });

  test("creates a payment and reads it back with the amount in minor units", async () => {
    const created = await provider.createPayment(input);

    const fetched = await provider.getPayment(created.id);

    expect(created).toMatchObject({ status: "open", amountMinor: 1050, currency: "EUR" });
    expect(created.id).toMatch(/^tr_/);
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
    await expect(provider.getPayment("tr_doesnotexist")).rejects.toBeInstanceOf(
      ProviderRejectedError,
    );
  });
});

describe("Mollie client request and failure handling", () => {
  test("sends the key, the idempotency key and a decimal amount", async () => {
    const { fetch: fake, requests } = scriptedFetch([new Response(paymentBody(), { status: 201 })]);

    await providerWith(fake).createPayment(input);

    const request = requests[0];
    const headers = request?.init.headers as Record<string, string>;
    expect(request?.url).toBe("https://provider.example.com/v2/payments");
    expect(headers.authorization).toBe("Bearer test_unit");
    expect(headers["idempotency-key"]).toBe(input.idempotencyKey);
    expect(JSON.parse(String(request?.init.body))).toMatchObject({
      amount: { currency: "EUR", value: "10.50" },
      description: "Order 1001",
      metadata: { payment_id: input.paymentId },
    });
  });

  test("retries a server error and succeeds on a later attempt", async () => {
    const { fetch: fake, requests } = scriptedFetch([
      new Response("", { status: 503 }),
      new Error("connection reset"),
      new Response(paymentBody(), { status: 201 }),
    ]);

    const payment = await providerWith(fake).createPayment(input);

    expect(payment.id).toBe("tr_abc123");
    expect(requests).toHaveLength(3);
  });

  test("gives up after three attempts and reports the provider as unavailable", async () => {
    const { fetch: fake, requests } = scriptedFetch([
      new Response("", { status: 500 }),
      new Response("", { status: 502 }),
      new Response("", { status: 429 }),
    ]);

    const attempt = providerWith(fake).createPayment(input);

    await expect(attempt).rejects.toBeInstanceOf(ProviderUnavailableError);
    expect(requests).toHaveLength(3);
  });

  test("does not retry a request the provider refused", async () => {
    const { fetch: fake, requests } = scriptedFetch([new Response("", { status: 422 })]);

    const attempt = providerWith(fake).createPayment(input);

    await expect(attempt).rejects.toBeInstanceOf(ProviderRejectedError);
    expect(requests).toHaveLength(1);
  });

  test.each([
    ["an unknown status", { status: "settled" }],
    ["an id that is not a payment id", { id: "../../admin" }],
    ["an amount with three decimals", { amount: { currency: "EUR", value: "10.500" } }],
    ["a currency it does not handle", { amount: { currency: "USD", value: "10.50" } }],
  ])("refuses a response with %s", async (_case, overrides) => {
    const responses = [1, 2, 3].map(() => new Response(paymentBody(overrides), { status: 200 }));
    const { fetch: fake } = scriptedFetch(responses);

    const attempt = providerWith(fake).getPayment("tr_abc123");

    await expect(attempt).rejects.toThrow();
  });

  test.each([401, 403, 404])(
    "a %i on create is our problem, not a refusal of the payment, and is not retried",
    async (status) => {
      const { fetch: fake, requests } = scriptedFetch([new Response("", { status })]);

      const error = await providerWith(fake)
        .createPayment(input)
        .catch((caught: unknown) => caught);

      // Recording this as a refusal would mark the payment failed for good,
      // even after the API key is fixed.
      expect(error).toBeInstanceOf(ProviderUnavailableError);
      expect(error).not.toBeInstanceOf(ProviderRejectedError);
      expect(requests).toHaveLength(1);
    },
  );

  test("a conflict with a request still in flight is retried", async () => {
    const { fetch: fake, requests } = scriptedFetch([
      new Response("", { status: 409 }),
      new Response(paymentBody(), { status: 201 }),
    ]);

    const payment = await providerWith(fake).createPayment(input);

    expect(payment.id).toBe("tr_abc123");
    expect(requests).toHaveLength(2);
  });

  test.each([
    ["a javascript: address", "javascript:alert(document.cookie)"],
    ["a data: address", "data:text/html,<script>alert(1)</script>"],
    ["plain http from a provider reached over https", "http://www.mollie.com/checkout/abc"],
  ])("refuses a checkout link that is %s", async (_case, href) => {
    const body = paymentBody({ _links: { checkout: { href } } });
    const { fetch: fake } = scriptedFetch([new Response(body, { status: 201 })]);

    const attempt = providerWith(fake).createPayment(input);

    await expect(attempt).rejects.toBeInstanceOf(ProviderUnavailableError);
  });

  test("never puts a malformed id in a URL", async () => {
    const { fetch: fake, requests } = scriptedFetch([]);

    const attempt = providerWith(fake).getPayment("tr_x/../../v2/refunds");

    await expect(attempt).rejects.toBeInstanceOf(ProviderRejectedError);
    expect(requests).toHaveLength(0);
  });
});
