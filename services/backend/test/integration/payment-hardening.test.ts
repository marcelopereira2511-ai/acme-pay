import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { setMerchantScope, setUserScope, withTransaction } from "../../src/db/tenant.ts";
import { beginCreate, finishCreate, LOCK_SECONDS } from "../../src/payments/create.ts";
import type { ProviderPayment } from "../../src/payments/provider.ts";
import {
  createTestEnvironment,
  type TestEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";

// Cases found in the security review of phase 2. Each one failed, or could
// not be ruled out, before the fix it now guards.

let env: TestEnvironment;
let merchant: TestMerchant;
let developer: TestUser;

const input = { amount_minor: 2500, currency: "EUR", description: "Order 2002" } as const;

async function asMerchant<Result>(
  work: (client: pg.PoolClient) => Promise<Result>,
): Promise<Result> {
  return withTransaction(env.appPool, async (client) => {
    await setUserScope(client, developer.id);
    await setMerchantScope(client, merchant.id);
    return work(client);
  });
}

async function createOpenPayment(): Promise<{ id: string; provider_payment_id: string }> {
  const response = await env.app.inject({
    method: "POST",
    url: "/v1/payments",
    headers: { ...(await developer.headers()), "idempotency-key": randomUUID() },
    payload: input,
  });
  return response.json().data;
}

function accepted(id: string): ProviderPayment {
  return {
    id,
    status: "open",
    amountMinor: input.amount_minor,
    currency: "EUR",
    checkoutUrl: "https://checkout.example.com/pay",
  };
}

beforeAll(async () => {
  env = await createTestEnvironment();
  merchant = await env.createMerchant();
  developer = await env.createUser();
  await env.addMember(merchant, developer, "developer");
});

afterAll(async () => {
  await env.close();
});

describe("a slow request that lost its idempotency key to a retry", () => {
  /** Begins a request, then makes its lock look older than the lock period. */
  async function beginThenExpire(key: string): Promise<{ paymentId: string; lockToken: string }> {
    const begun = await asMerchant((client) => beginCreate(client, merchant.id, key, input));
    if (begun.kind !== "proceed") {
      throw new Error("expected a new request to proceed");
    }
    await env.admin.query(
      "UPDATE idempotency_keys SET locked_at = now() - make_interval(secs => $3) WHERE merchant_id = $1 AND key = $2",
      [merchant.id, key, LOCK_SECONDS + 1],
    );
    return { paymentId: begun.payment.id, lockToken: begun.lockToken };
  }

  test("cannot store its answer over the retry's", async () => {
    const key = randomUUID();
    const slow = await beginThenExpire(key);
    const retry = await asMerchant((client) => beginCreate(client, merchant.id, key, input));
    if (retry.kind !== "proceed") {
      throw new Error("expected the retry to take over");
    }

    // The slow request finally hears that the provider refused the payment.
    const late = asMerchant((client) =>
      finishCreate(client, merchant.id, key, slow.lockToken, slow.paymentId, { kind: "rejected" }),
    );
    await expect(late).rejects.toMatchObject({ statusCode: 409, code: "idempotency_in_progress" });

    // The retry, which holds the key, records that the provider accepted it.
    const stored = await asMerchant((client) =>
      finishCreate(client, merchant.id, key, retry.lockToken, retry.payment.id, {
        kind: "accepted",
        payment: accepted("cs_test_fencedretry"),
      }),
    );
    const payment = await env.admin.query("SELECT status FROM payments WHERE id = $1", [
      slow.paymentId,
    ]);
    expect(retry.payment.id).toBe(slow.paymentId);
    expect(stored?.status).toBe(201);
    expect(payment.rows[0].status).toBe("open");
  });

  test("cannot unlock the key the retry is holding", async () => {
    const key = randomUUID();
    const slow = await beginThenExpire(key);
    await asMerchant((client) => beginCreate(client, merchant.id, key, input));

    const late = asMerchant((client) =>
      finishCreate(client, merchant.id, key, slow.lockToken, slow.paymentId, {
        kind: "unavailable",
        needsNewIdempotencyKey: false,
      }),
    );
    await expect(late).rejects.toMatchObject({ statusCode: 409 });

    // Still locked by the retry: a third request must wait, not start another provider call.
    const third = asMerchant((client) => beginCreate(client, merchant.id, key, input));
    await expect(third).rejects.toMatchObject({ code: "idempotency_in_progress" });
  });

  test("the answer always describes the payment as it is, not as the request assumed", async () => {
    const key = randomUUID();
    const begun = await asMerchant((client) => beginCreate(client, merchant.id, key, input));
    if (begun.kind !== "proceed") {
      throw new Error("expected a new request to proceed");
    }
    // Another attempt already recorded the provider's refusal.
    await asMerchant((client) =>
      client.query("UPDATE payments SET status = 'failed', version = version + 1 WHERE id = $1", [
        begun.payment.id,
      ]),
    );

    const stored = await asMerchant((client) =>
      finishCreate(client, merchant.id, key, begun.lockToken, begun.payment.id, {
        kind: "accepted",
        payment: accepted("cs_test_toolate"),
      }),
    );

    // Not a 201 claiming success for a payment that is failed.
    expect(stored?.status).toBe(422);
  });
});

describe("provider data that does not match our record", () => {
  test("a status for a different provider payment is not applied", async () => {
    const mine = await createOpenPayment();
    const other = await createOpenPayment();
    await env.simulator.setStatus(other.provider_payment_id, "paid");
    // Our record is made to point at nothing the provider reports for it.
    const { applyProviderStatus } = await import("../../src/payments/sync.ts");

    const attempt = asMerchant((client) =>
      applyProviderStatus(
        client,
        mine.id,
        { ...accepted(other.provider_payment_id), status: "paid" },
        "provider",
      ),
    );

    await expect(attempt).rejects.toMatchObject({ code: "provider_mismatch" });
    const status = await env.admin.query("SELECT status FROM payments WHERE id = $1", [mine.id]);
    expect(status.rows[0].status).toBe("open");
  });
});

describe("list cursor", () => {
  test.each([
    ["a number where the time should be", ["1", randomUUID()]],
    ["a month that does not exist", ["2026-13-01T00:00:00.000000", randomUUID()]],
    ["an id that is not a uuid", ["2026-11-16T10:00:00.000000", "abc"]],
  ])("a cursor with %s is a client error, not a server error", async (_case, parts) => {
    const cursor = Buffer.from(JSON.stringify(parts)).toString("base64url");

    const response = await env.app.inject({
      method: "GET",
      url: `/v1/payments?cursor=${cursor}`,
      headers: await developer.headers(),
    });

    expect(response.statusCode).toBe(400);
  });
});

describe("guarantees that hold even against direct SQL as the application role", () => {
  test("a provider payment id cannot be changed once set", async () => {
    const payment = await createOpenPayment();

    const attempt = asMerchant((client) =>
      client.query(
        "UPDATE payments SET provider_payment_id = 'cs_test_someoneelses', version = version + 1 WHERE id = $1",
        [payment.id],
      ),
    );

    await expect(attempt).rejects.toThrow(/cannot change once set/);
  });

  test("a payment cannot be committed as paid without its ledger transaction", async () => {
    const payment = await createOpenPayment();

    const attempt = asMerchant((client) =>
      client.query("UPDATE payments SET status = 'paid', version = version + 1 WHERE id = $1", [
        payment.id,
      ]),
    );

    await expect(attempt).rejects.toThrow(/is paid but has no ledger transaction/);
    const status = await env.admin.query("SELECT status FROM payments WHERE id = $1", [payment.id]);
    expect(status.rows[0].status).toBe("open");
  });

  async function bookCapture(client: pg.PoolClient, paymentId: string, amount: number) {
    await client.query(
      `INSERT INTO ledger_accounts (merchant_id, type)
       VALUES ($1, 'provider_receivable'), ($1, 'merchant_balance')
       ON CONFLICT DO NOTHING`,
      [merchant.id],
    );
    const transaction = await client.query<{ id: string }>(
      `INSERT INTO ledger_transactions (merchant_id, payment_id, kind, currency)
       VALUES ($1, $2, 'payment_captured', 'EUR') RETURNING id`,
      [merchant.id, paymentId],
    );
    await client.query(
      `INSERT INTO ledger_entries (transaction_id, merchant_id, account_id, direction, amount_minor)
       SELECT $1, $2, id, CASE type WHEN 'provider_receivable' THEN 'debit' ELSE 'credit' END, $3
       FROM ledger_accounts WHERE merchant_id = $2`,
      [transaction.rows[0]?.id, merchant.id, amount],
    );
  }

  test("a balanced capture cannot be booked for a payment that is not paid", async () => {
    const payment = await createOpenPayment();

    const attempt = asMerchant((client) => bookCapture(client, payment.id, input.amount_minor));

    await expect(attempt).rejects.toThrow(/does not match its payment: status open/);
  });

  test("a balanced capture cannot be booked for an amount other than the payment's", async () => {
    const payment = await createOpenPayment();

    const attempt = asMerchant(async (client) => {
      await client.query(
        "UPDATE payments SET status = 'paid', version = version + 1 WHERE id = $1",
        [payment.id],
      );
      await bookCapture(client, payment.id, input.amount_minor * 100);
    });

    await expect(attempt).rejects.toThrow(/does not match its payment/);
  });
});
