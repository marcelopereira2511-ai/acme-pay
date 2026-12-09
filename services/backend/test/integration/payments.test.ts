import { randomUUID } from "node:crypto";
import type { LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { setMerchantScope, setUserScope, withTransaction } from "../../src/db/tenant.ts";
import { TRANSITIONS } from "../../src/payments/state.ts";
import {
  createTestEnvironment,
  type TestEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";

let env: TestEnvironment;
let merchant: TestMerchant;
let otherMerchant: TestMerchant;
let developer: TestUser;
let analyst: TestUser;
let outsider: TestUser;

const validBody = { amount_minor: 1050, currency: "EUR", description: "Order 1001" };

async function createPayment(
  user: TestUser,
  body: unknown = validBody,
  key: string = randomUUID(),
): Promise<LightMyRequestResponse> {
  return env.app.inject({
    method: "POST",
    url: "/v1/payments",
    headers: { ...(await user.headers()), "idempotency-key": key },
    payload: body as Record<string, unknown>,
  });
}

async function refresh(user: TestUser, paymentId: string): Promise<LightMyRequestResponse> {
  return env.app.inject({
    method: "POST",
    url: `/v1/payments/${paymentId}/refresh`,
    headers: await user.headers(),
  });
}

async function detail(user: TestUser, paymentId: string): Promise<LightMyRequestResponse> {
  return env.app.inject({
    method: "GET",
    url: `/v1/payments/${paymentId}`,
    headers: await user.headers(),
  });
}

/** Debits minus credits over the whole ledger. Must always be zero. */
async function ledgerSum(): Promise<number> {
  const result = await env.admin.query<{ sum: number }>(
    `SELECT coalesce(sum(CASE direction WHEN 'debit' THEN amount_minor ELSE -amount_minor END), 0)::int AS sum
     FROM ledger_entries`,
  );
  return result.rows[0]?.sum ?? Number.NaN;
}

async function count(sql: string, params: unknown[]): Promise<number> {
  const result = await env.admin.query<{ count: number }>(sql, params);
  return result.rows[0]?.count ?? Number.NaN;
}

beforeAll(async () => {
  env = await createTestEnvironment();
  merchant = await env.createMerchant();
  otherMerchant = await env.createMerchant();
  developer = await env.createUser();
  analyst = await env.createUser();
  outsider = await env.createUser();
  await env.addMember(merchant, developer, "developer");
  await env.addMember(merchant, analyst, "analyst");
  await env.addMember(otherMerchant, outsider, "owner");
});

afterAll(async () => {
  await env.close();
});

describe("a complete test payment", () => {
  test("is created open, paid by the customer, and booked in the ledger", async () => {
    const created = await createPayment(developer);
    const payment = created.json().data;

    await env.simulator.setStatus(payment.provider_payment_id, "paid");
    const refreshed = await refresh(developer, payment.id);
    const full = (await detail(developer, payment.id)).json().data;

    expect(created.statusCode).toBe(201);
    expect(payment).toMatchObject({ status: "open", amount_minor: 1050, currency: "EUR" });
    expect(payment.provider_payment_id).toMatch(/^cs_test_/);
    expect(payment.checkout_url).toContain(payment.provider_payment_id);
    expect(refreshed.json().data.status).toBe("paid");
    expect(full.events.map((event: { to_status: string }) => event.to_status)).toEqual([
      "created",
      "open",
      "paid",
    ]);
    expect(full.ledger_entries).toMatchObject([
      { account: "provider_receivable", direction: "debit", amount_minor: 1050 },
      { account: "merchant_balance", direction: "credit", amount_minor: 1050 },
    ]);
    // One transaction id shared by both entries.
    expect(
      new Set(full.ledger_entries.map((e: { transaction_id: string }) => e.transaction_id)).size,
    ).toBe(1);
    expect(await ledgerSum()).toBe(0);
  });

  test("a payment that is not paid has no ledger entries", async () => {
    const payment = (await createPayment(developer)).json().data;

    await env.simulator.setStatus(payment.provider_payment_id, "expired");
    await refresh(developer, payment.id);
    const full = (await detail(developer, payment.id)).json().data;

    expect(full.status).toBe("expired");
    expect(full.ledger_entries).toEqual([]);
  });
});

describe("idempotency keys", () => {
  test("the same key and body returns the same response and creates one payment", async () => {
    const key = randomUUID();
    const before = await env.simulator.paymentCount();

    const first = await createPayment(developer, validBody, key);
    const second = await createPayment(developer, validBody, key);

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.json()).toEqual(first.json());
    expect(await env.simulator.paymentCount()).toBe(before + 1);
  });

  test("the same key with a different body is an error", async () => {
    const key = randomUUID();
    await createPayment(developer, validBody, key);

    const second = await createPayment(developer, { ...validBody, amount_minor: 9999 }, key);

    expect(second.statusCode).toBe(422);
    expect(second.json().error.code).toBe("idempotency_key_reused");
  });

  test("ten simultaneous requests with one key create exactly one payment", async () => {
    const key = randomUUID();
    const before = await env.simulator.paymentCount();

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => createPayment(developer, validBody, key)),
    );

    const statuses = responses.map((response) => response.statusCode);
    const ids = new Set(
      responses.filter((r) => r.statusCode === 201).map((r) => r.json().data.id as string),
    );
    // Each is either the answer or "still being processed"; never a second payment.
    expect(statuses.every((status) => status === 201 || status === 409)).toBe(true);
    expect(statuses).toContain(201);
    expect(ids.size).toBe(1);
    expect(await env.simulator.paymentCount()).toBe(before + 1);
    expect(
      await count(
        `SELECT count(*)::int AS count FROM payments
         WHERE id = (SELECT resource_id FROM idempotency_keys WHERE merchant_id = $1 AND key = $2)`,
        [merchant.id, key],
      ),
    ).toBe(1);
  });

  test("the same key in two merchants is two different payments", async () => {
    const key = randomUUID();

    const mine = await createPayment(developer, validBody, key);
    const theirs = await createPayment(outsider, validBody, key);

    expect(mine.statusCode).toBe(201);
    expect(theirs.statusCode).toBe(201);
    expect(theirs.json().data.id).not.toBe(mine.json().data.id);
  });

  test("a request without the header is refused", async () => {
    const response = await env.app.inject({
      method: "POST",
      url: "/v1/payments",
      headers: await developer.headers(),
      payload: validBody,
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("idempotency_key_required");
  });
});

describe("repeated and concurrent status updates", () => {
  test("refreshing a paid payment ten times makes one transition and one ledger transaction", async () => {
    const payment = (await createPayment(developer)).json().data;
    await env.simulator.setStatus(payment.provider_payment_id, "paid");

    for (let i = 0; i < 10; i += 1) {
      await refresh(developer, payment.id);
    }

    expect(
      await count(
        "SELECT count(*)::int AS count FROM payment_events WHERE payment_id = $1 AND to_status = 'paid'",
        [payment.id],
      ),
    ).toBe(1);
    expect(
      await count("SELECT count(*)::int AS count FROM ledger_transactions WHERE payment_id = $1", [
        payment.id,
      ]),
    ).toBe(1);
  });

  test("ten refreshes at the same time still book the payment once", async () => {
    const payment = (await createPayment(developer)).json().data;
    await env.simulator.setStatus(payment.provider_payment_id, "paid");

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => refresh(developer, payment.id)),
    );

    expect(responses.every((r) => r.statusCode === 200 || r.statusCode === 409)).toBe(true);
    expect((await detail(developer, payment.id)).json().data.status).toBe("paid");
    expect(
      await count(
        "SELECT count(*)::int AS count FROM ledger_entries WHERE transaction_id IN (SELECT id FROM ledger_transactions WHERE payment_id = $1)",
        [payment.id],
      ),
    ).toBe(2);
    expect(await ledgerSum()).toBe(0);
  });

  test("stale news from the provider does not move a paid payment backwards", async () => {
    const payment = (await createPayment(developer)).json().data;
    await env.simulator.setStatus(payment.provider_payment_id, "paid");
    await refresh(developer, payment.id);

    await env.simulator.setStatus(payment.provider_payment_id, "open");
    const response = await refresh(developer, payment.id);

    expect(response.statusCode).toBe(200);
    expect(response.json().data.status).toBe("paid");
  });
});

describe("when the provider is down", () => {
  test("the payment stays created, and a retry with the same key finishes it once", async () => {
    const key = randomUUID();
    const before = await env.simulator.paymentCount();
    await env.simulator.failNextRequests(1);

    const failed = await createPayment(developer, validBody, key);
    const stuck = await env.admin.query(
      `SELECT status, provider_payment_id FROM payments
       WHERE id = (SELECT resource_id FROM idempotency_keys WHERE merchant_id = $1 AND key = $2)`,
      [merchant.id, key],
    );
    const retried = await createPayment(developer, validBody, key);

    expect(failed.statusCode).toBe(503);
    expect(failed.json().error.code).toBe("provider_unavailable");
    expect(stuck.rows).toEqual([{ status: "created", provider_payment_id: null }]);
    expect(retried.statusCode).toBe(201);
    expect(retried.json().data.status).toBe("open");
    expect(await env.simulator.paymentCount()).toBe(before + 1);
    expect(
      await count("SELECT count(*)::int AS count FROM payments WHERE id = $1", [
        retried.json().data.id,
      ]),
    ).toBe(1);
  });

  test("a refresh reports the outage and changes nothing", async () => {
    const payment = (await createPayment(developer)).json().data;
    await env.simulator.setStatus(payment.provider_payment_id, "paid");
    await env.simulator.failNextRequests(1);

    const response = await refresh(developer, payment.id);

    expect(response.statusCode).toBe(503);
    expect((await detail(developer, payment.id)).json().data.status).toBe("open");
  });
});

describe("request validation", () => {
  test.each([
    ["a zero amount", { ...validBody, amount_minor: 0 }],
    ["an amount under the provider's minimum", { ...validBody, amount_minor: 49 }],
    ["a negative amount", { ...validBody, amount_minor: -100 }],
    ["a fractional amount", { ...validBody, amount_minor: 10.5 }],
    ["an amount as a string", { ...validBody, amount_minor: "1050" }],
    ["an amount above the limit", { ...validBody, amount_minor: 100_000_001 }],
    ["a currency that is not supported", { ...validBody, currency: "USD" }],
    ["an empty description", { ...validBody, description: "   " }],
    ["a description with a NUL", { ...validBody, description: "Order\u000042" }],
    ["a description with a line break", { ...validBody, description: "Order\n42" }],
    [
      "a description with a right-to-left override",
      { ...validBody, description: "Order \u202e42" },
    ],
    ["a merchant_id in the body", { ...validBody, merchant_id: randomUUID() }],
    ["a status in the body", { ...validBody, status: "paid" }],
  ])("refuses %s", async (_case, body) => {
    const response = await createPayment(developer, body);

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("validation_error");
  });
});

describe("access to payments", () => {
  test("an analyst can read payments but cannot create one", async () => {
    const payment = (await createPayment(developer)).json().data;

    const read = await detail(analyst, payment.id);
    const create = await createPayment(analyst);
    const refreshed = await refresh(analyst, payment.id);

    expect(read.statusCode).toBe(200);
    expect(create.statusCode).toBe(403);
    expect(refreshed.statusCode).toBe(403);
  });

  test("a payment of another merchant answers not found, for reading and for refreshing", async () => {
    const payment = (await createPayment(developer)).json().data;

    const read = await detail(outsider, payment.id);
    const refreshed = await refresh(outsider, payment.id);

    expect(read.statusCode).toBe(404);
    expect(refreshed.statusCode).toBe(404);
  });

  test("the list holds only the caller's merchant and walks every payment once", async () => {
    const quiet = await env.createMerchant();
    const owner = await env.createUser();
    await env.addMember(quiet, owner, "owner");
    const created: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      created.push((await createPayment(owner)).json().data.id);
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string =
        cursor === null ? "/v1/payments?limit=2" : `/v1/payments?limit=2&cursor=${cursor}`;
      const page = (
        await env.app.inject({ method: "GET", url, headers: await owner.headers() })
      ).json();
      seen.push(...page.data.map((payment: { id: string }) => payment.id));
      cursor = page.next_cursor;
    } while (cursor !== null);

    // Newest first, each exactly once, nothing from any other merchant.
    expect(seen).toEqual(created.toReversed());
  });

  test("a cursor that was tampered with is refused", async () => {
    const response = await env.app.inject({
      method: "GET",
      url: "/v1/payments?cursor=bm90LWEtY3Vyc29y",
      headers: await developer.headers(),
    });

    expect(response.statusCode).toBe(400);
  });
});

describe("guarantees enforced by the database itself", () => {
  async function asMerchant<T>(work: Parameters<typeof withTransaction<T>>[1]): Promise<T> {
    return withTransaction(env.appPool, async (client) => {
      await setUserScope(client, developer.id);
      await setMerchantScope(client, merchant.id);
      return work(client);
    });
  }

  test("the transition table in the database matches the one in the code", async () => {
    const result = await env.admin.query<{ from_status: string; to_status: string }>(
      "SELECT from_status, to_status FROM payment_status_transitions",
    );
    const inDatabase = result.rows.map((row) => `${row.from_status}>${row.to_status}`).toSorted();
    const inCode = Object.entries(TRANSITIONS)
      .flatMap(([from, targets]) => targets.map((to) => `${from}>${to}`))
      .toSorted();

    expect(inDatabase).toEqual(inCode);
  });

  test("a paid payment cannot be reopened, even by direct SQL", async () => {
    const payment = (await createPayment(developer)).json().data;
    await env.simulator.setStatus(payment.provider_payment_id, "paid");
    await refresh(developer, payment.id);

    const attempt = asMerchant((client) =>
      client.query("UPDATE payments SET status = 'open', version = version + 1 WHERE id = $1", [
        payment.id,
      ]),
    );

    await expect(attempt).rejects.toThrow(/cannot go from paid to open/);
  });

  test("an update that does not advance the version is refused", async () => {
    const payment = (await createPayment(developer)).json().data;

    const attempt = asMerchant((client) =>
      client.query("UPDATE payments SET status = 'pending' WHERE id = $1", [payment.id]),
    );

    await expect(attempt).rejects.toThrow(/version must increase by one/);
  });

  test("the amount of a payment cannot be changed", async () => {
    const payment = (await createPayment(developer)).json().data;

    const attempt = asMerchant((client) =>
      client.query("UPDATE payments SET amount_minor = 1 WHERE id = $1", [payment.id]),
    );

    await expect(attempt).rejects.toThrow(/permission denied/);
  });

  test("ledger entries that do not balance cannot be committed", async () => {
    const payment = (await createPayment(developer)).json().data;

    const attempt = asMerchant(async (client) => {
      await client.query(
        `INSERT INTO ledger_accounts (merchant_id, type) VALUES ($1, 'provider_receivable'), ($1, 'merchant_balance')
         ON CONFLICT DO NOTHING`,
        [merchant.id],
      );
      const transaction = await client.query<{ id: string }>(
        `INSERT INTO ledger_transactions (merchant_id, payment_id, kind, currency)
         VALUES ($1, $2, 'payment_captured', 'EUR') RETURNING id`,
        [merchant.id, payment.id],
      );
      await client.query(
        `INSERT INTO ledger_entries (transaction_id, merchant_id, account_id, direction, amount_minor)
         SELECT $1, $2, id, CASE type WHEN 'provider_receivable' THEN 'debit' ELSE 'credit' END,
                CASE type WHEN 'provider_receivable' THEN 1050 ELSE 1000 END
         FROM ledger_accounts WHERE merchant_id = $2`,
        [transaction.rows[0]?.id, merchant.id],
      );
    });

    await expect(attempt).rejects.toThrow(/does not balance: debits 1050, credits 1000/);
    expect(await ledgerSum()).toBe(0);
  });

  test("a ledger transaction with no entries cannot be committed", async () => {
    const payment = (await createPayment(developer)).json().data;

    const attempt = asMerchant((client) =>
      client.query(
        `INSERT INTO ledger_transactions (merchant_id, payment_id, kind, currency)
         VALUES ($1, $2, 'payment_captured', 'EUR')`,
        [merchant.id, payment.id],
      ),
    );

    await expect(attempt).rejects.toThrow(/does not balance/);
  });

  test.each([
    ["update a ledger entry", "UPDATE ledger_entries SET amount_minor = 1"],
    ["delete a ledger entry", "DELETE FROM ledger_entries"],
    ["delete a ledger transaction", "DELETE FROM ledger_transactions"],
    ["rewrite payment history", "UPDATE payment_events SET to_status = 'paid'"],
    ["delete a payment", "DELETE FROM payments"],
    ["delete an idempotency key", "DELETE FROM idempotency_keys"],
    [
      "add a transition to the state machine",
      "INSERT INTO payment_status_transitions VALUES ('paid', 'open')",
    ],
  ])("the application role is not allowed to %s", async (_action, sql) => {
    await expect(env.appPool.query(sql)).rejects.toThrow(/permission denied/);
  });

  test("after everything above, the whole ledger still sums to zero", async () => {
    expect(await ledgerSum()).toBe(0);
  });
});
