import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  createEventsEnvironment,
  type EventsEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";
import { createPaidPayment, ledgerSum, merchantBalance, requestRefund } from "./flows.ts";

// B6 (ADR 0044): the balance is read from the ledger, a payout is made by someone who owns or
// administers the merchant behind a recent second factor, and nothing here can overdraw it.

let env: EventsEnvironment;

beforeAll(async () => {
  env = await createEventsEnvironment();
});
afterAll(async () => {
  await env.close();
});

interface Shop {
  readonly merchant: TestMerchant;
  readonly owner: TestUser;
  readonly admin: TestUser;
  readonly developer: TestUser;
  readonly analyst: TestUser;
  readonly support: TestUser;
}

async function createShop(): Promise<Shop> {
  const merchant = await env.createMerchant();
  const roles = ["owner", "admin", "developer", "analyst", "support"] as const;
  const [owner, admin, developer, analyst, support] = await Promise.all(
    roles.map(async (role) => {
      const user = await env.createUser();
      await env.addMember(merchant, user, role);
      return user;
    }),
  );
  if (!owner || !admin || !developer || !analyst || !support) {
    throw new Error("users not made");
  }
  return { merchant, owner, admin, developer, analyst, support };
}

const SECOND_MS = 1000;
const steppedUp = (user: TestUser, secondsAgo = 60) =>
  user.headers({ aal: "aal2", totpAt: new Date(Date.now() - secondsAgo * SECOND_MS) });

async function getBalance(user: TestUser) {
  const response = await env.app.inject({
    method: "GET",
    url: "/v1/balance",
    headers: await user.headers(),
  });
  return { status: response.statusCode, data: response.json().data, body: response.body };
}

async function makePayout(
  user: TestUser,
  payload: unknown,
  options: { key?: string | null; headers?: Promise<{ authorization: string }> } = {},
) {
  const key = options.key === undefined ? randomUUID() : options.key;
  const response = await env.app.inject({
    method: "POST",
    url: "/v1/payouts",
    headers: {
      ...(await (options.headers ?? steppedUp(user))),
      ...(key === null ? {} : { "idempotency-key": key }),
    },
    payload: payload as Record<string, unknown>,
  });
  return { status: response.statusCode, json: response.json() };
}

describe("GET /v1/balance", () => {
  test("is what the ledger holds, broken down by where it came from", async () => {
    const shop = await createShop();
    const payment = await createPaidPayment(env, shop.developer, 1000);
    await requestRefund(env, shop.owner, payment.id, { amount_minor: 200 });
    const disputed = await createPaidPayment(env, shop.developer, 500);
    const disputeId = await env.simulator.openDispute(disputed.provider_payment_id, {
      amount: 300,
    });
    await env.runInbox();
    await env.simulator.setDisputeStatus(disputeId, "lost");
    await env.runInbox();
    await makePayout(shop.owner, { amount_minor: 100 });

    const { status, data } = await getBalance(shop.owner);

    expect(status).toBe(200);
    expect(data).toEqual({
      currency: "EUR",
      available_minor: 1000 + 500 - 200 - 300 - 100,
      captured_minor: 1500,
      refunded_minor: 200,
      disputed_minor: 300,
      paid_out_minor: 100,
    });
    expect(data.available_minor).toBe(await merchantBalance(env, shop.merchant.id));
  });

  test("a dispute that was won costs nothing in the end", async () => {
    const shop = await createShop();
    const payment = await createPaidPayment(env, shop.developer, 1000);
    const disputeId = await env.simulator.openDispute(payment.provider_payment_id);
    await env.runInbox();
    await env.simulator.setDisputeStatus(disputeId, "won");
    await env.runInbox();

    const { data } = await getBalance(shop.owner);

    expect(data).toMatchObject({ available_minor: 1000, disputed_minor: 0 });
  });

  test("a merchant with nothing yet has a balance of zero", async () => {
    const shop = await createShop();

    const { status, data } = await getBalance(shop.owner);

    expect(status).toBe(200);
    expect(data).toEqual({
      currency: "EUR",
      available_minor: 0,
      captured_minor: 0,
      refunded_minor: 0,
      disputed_minor: 0,
      paid_out_minor: 0,
    });
  });

  test("is for those who keep the books, and only for the merchant asked about", async () => {
    const shop = await createShop();
    const other = await createShop();
    await createPaidPayment(env, other.developer, 777);

    const statuses = await Promise.all(
      [shop.owner, shop.admin, shop.analyst, shop.developer, shop.support].map(
        async (user) => (await getBalance(user)).status,
      ),
    );
    const own = await getBalance(shop.owner);

    expect(statuses).toEqual([200, 200, 200, 403, 403]);
    expect(own.data.available_minor).toBe(0);
  });

  test("needs a signed-in person", async () => {
    const response = await env.app.inject({ method: "GET", url: "/v1/balance" });

    expect(response.statusCode).toBe(401);
  });
});

describe("POST /v1/payouts", () => {
  test("pays out part of the balance: the payout, its ledger entries and its audit record", async () => {
    const shop = await createShop();
    await createPaidPayment(env, shop.developer, 1000);

    const { status, json } = await makePayout(shop.owner, { amount_minor: 600 });

    expect(status).toBe(201);
    expect(json.data).toMatchObject({ amount_minor: 600, currency: "EUR" });
    expect(await merchantBalance(env, shop.merchant.id)).toBe(400);
    expect(await ledgerSum(env)).toBe(0);
    const entries = await env.admin.query(
      `SELECT ledger_accounts.type, ledger_entries.direction, ledger_entries.amount_minor
       FROM ledger_entries
       JOIN ledger_transactions ON ledger_transactions.id = ledger_entries.transaction_id
       JOIN ledger_accounts ON ledger_accounts.id = ledger_entries.account_id
       WHERE ledger_transactions.payout_id = $1 ORDER BY ledger_accounts.type`,
      [json.data.id],
    );
    expect(entries.rows).toEqual([
      { type: "merchant_balance", direction: "debit", amount_minor: 600 },
      { type: "provider_receivable", direction: "credit", amount_minor: 600 },
    ]);
    const audit = await env.admin.query(
      "SELECT actor_user_id, target, detail FROM audit_log WHERE action = 'payout.created' AND target = $1",
      [json.data.id],
    );
    expect(audit.rows).toEqual([
      { actor_user_id: shop.owner.id, target: json.data.id, detail: { amount_minor: 600 } },
    ]);
  });

  test("cannot be for more than the balance, and leaves nothing behind", async () => {
    const shop = await createShop();
    await createPaidPayment(env, shop.developer, 1000);

    const { status, json } = await makePayout(shop.owner, { amount_minor: 1001 });

    expect(status).toBe(422);
    expect(json.error.code).toBe("insufficient_balance");
    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);
    const made = await env.admin.query("SELECT 1 FROM payouts WHERE merchant_id = $1", [
      shop.merchant.id,
    ]);
    expect(made.rowCount).toBe(0);
  });

  test("two asked for at the same moment cannot both fit in what is left", async () => {
    const shop = await createShop();
    await createPaidPayment(env, shop.developer, 1000);

    const results = await Promise.all([
      makePayout(shop.owner, { amount_minor: 600 }),
      makePayout(shop.admin, { amount_minor: 600 }),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual([201, 422]);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(400);
  });

  test("the same Idempotency-Key pays out once and answers the same way again", async () => {
    const shop = await createShop();
    await createPaidPayment(env, shop.developer, 1000);
    const key = randomUUID();

    const first = await makePayout(shop.owner, { amount_minor: 300 }, { key });
    const again = await makePayout(shop.owner, { amount_minor: 300 }, { key });

    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.json.data.id).toBe(first.json.data.id);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(700);
  });

  test("two requests with the same key at the same moment are one payout, and both are answered with it", async () => {
    const shop = await createShop();
    await createPaidPayment(env, shop.developer, 1000);
    const key = randomUUID();

    const results = await Promise.all([
      makePayout(shop.owner, { amount_minor: 300 }, { key }),
      makePayout(shop.owner, { amount_minor: 300 }, { key }),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual([200, 201]);
    expect(results[0]?.json.data.id).toBe(results[1]?.json.data.id);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(700);
  });

  test("the same Idempotency-Key for another amount is refused", async () => {
    const shop = await createShop();
    await createPaidPayment(env, shop.developer, 1000);
    const key = randomUUID();
    await makePayout(shop.owner, { amount_minor: 300 }, { key });

    const { status, json } = await makePayout(shop.owner, { amount_minor: 301 }, { key });

    expect(status).toBe(422);
    expect(json.error.code).toBe("idempotency_key_reused");
    expect(await merchantBalance(env, shop.merchant.id)).toBe(700);
  });

  test("a replay still works when the balance has since gone below the amount", async () => {
    const shop = await createShop();
    await createPaidPayment(env, shop.developer, 1000);
    const key = randomUUID();
    await makePayout(shop.owner, { amount_minor: 900 }, { key });

    const again = await makePayout(shop.owner, { amount_minor: 900 }, { key });

    expect(again.status).toBe(200);
  });

  test("asks for a key, a recent second factor, and the right role", async () => {
    const shop = await createShop();
    await createPaidPayment(env, shop.developer, 1000);

    const noKey = await makePayout(shop.owner, { amount_minor: 100 }, { key: null });
    const passwordOnly = await makePayout(
      shop.owner,
      { amount_minor: 100 },
      { headers: shop.owner.headers() },
    );
    const stale = await makePayout(
      shop.owner,
      { amount_minor: 100 },
      { headers: steppedUp(shop.owner, 3600) },
    );
    const roles = await Promise.all(
      [shop.admin, shop.analyst, shop.developer, shop.support].map(
        async (user) => (await makePayout(user, { amount_minor: 100 })).status,
      ),
    );

    expect(noKey.status).toBe(400);
    expect(noKey.json.error.code).toBe("idempotency_key_required");
    expect(passwordOnly.status).toBe(403);
    expect(passwordOnly.json.error.code).toBe("step_up_required");
    expect(stale.json.error.code).toBe("step_up_required");
    expect(roles).toEqual([201, 403, 403, 403]);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(900);
  });

  test("takes an amount and nothing else", async () => {
    const shop = await createShop();
    await createPaidPayment(env, shop.developer, 1000);

    const bodies = [
      {},
      { amount_minor: 0 },
      { amount_minor: -5 },
      { amount_minor: 1.5 },
      { amount_minor: "100" },
      { amount_minor: 100_000_001 },
      { amount_minor: 100, merchant_id: randomUUID() },
      { amount_minor: 100, currency: "USD" },
    ];
    const statuses = await Promise.all(
      bodies.map(async (body) => (await makePayout(shop.owner, body)).status),
    );

    expect(statuses.every((status) => status === 400)).toBe(true);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);
  });
});

describe("GET /v1/payouts", () => {
  test("lists the merchant's payouts, newest first, a page at a time", async () => {
    const shop = await createShop();
    const other = await createShop();
    await createPaidPayment(env, shop.developer, 1000);
    await createPaidPayment(env, other.developer, 1000);
    const made = [];
    for (const amount of [100, 200, 300]) {
      made.push((await makePayout(shop.owner, { amount_minor: amount })).json.data.id);
    }
    await makePayout(other.owner, { amount_minor: 50 });

    const first = await env.app.inject({
      method: "GET",
      url: "/v1/payouts?limit=2",
      headers: await shop.analyst.headers(),
    });
    const second = await env.app.inject({
      method: "GET",
      url: `/v1/payouts?limit=2&cursor=${encodeURIComponent(first.json().next_cursor)}`,
      headers: await shop.analyst.headers(),
    });

    expect(first.statusCode).toBe(200);
    expect(first.json().data.map((row: { id: string }) => row.id)).toEqual([made[2], made[1]]);
    expect(second.json().data.map((row: { id: string }) => row.id)).toEqual([made[0]]);
    expect(second.json().next_cursor).toBeNull();
    expect(first.json().data[0]).toEqual({
      id: made[2],
      amount_minor: 300,
      currency: "EUR",
      created_at: expect.any(String),
    });
  });

  test("is for those who keep the books", async () => {
    const shop = await createShop();

    const statuses = await Promise.all(
      [shop.owner, shop.admin, shop.analyst, shop.developer, shop.support].map(async (user) => {
        const response = await env.app.inject({
          method: "GET",
          url: "/v1/payouts",
          headers: await user.headers(),
        });
        return response.statusCode;
      }),
    );

    expect(statuses).toEqual([200, 200, 200, 403, 403]);
  });

  test("refuses a cursor that is not one, and a query it does not know", async () => {
    const shop = await createShop();
    const headers = await shop.owner.headers();

    const bad = await env.app.inject({ method: "GET", url: "/v1/payouts?cursor=abc", headers });
    const extra = await env.app.inject({
      method: "GET",
      url: `/v1/payouts?merchant_id=${randomUUID()}`,
      headers,
    });

    expect(bad.statusCode).toBe(400);
    expect(extra.statusCode).toBe(400);
  });
});

describe("GET /v1/disputes", () => {
  test("lists the merchant's disputes with where each stands, and nobody else's", async () => {
    const shop = await createShop();
    const other = await createShop();
    const payment = await createPaidPayment(env, shop.developer, 1000);
    const foreign = await createPaidPayment(env, other.developer, 1000);
    const disputeId = await env.simulator.openDispute(payment.provider_payment_id, {
      amount: 250,
    });
    await env.simulator.openDispute(foreign.provider_payment_id);
    await env.runInbox();

    const response = await env.app.inject({
      method: "GET",
      url: "/v1/disputes",
      headers: await shop.support.headers(),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toHaveLength(1);
    expect(response.json().data[0]).toEqual({
      id: expect.any(String),
      payment_id: payment.id,
      provider_dispute_id: disputeId,
      amount_minor: 250,
      currency: "EUR",
      reason: "fraudulent",
      status: "needs_response",
      evidence_due_by: expect.any(String),
      created_at: expect.any(String),
      updated_at: expect.any(String),
    });
  });

  test("is for those who answer customers and keep the books, not for developers", async () => {
    const shop = await createShop();

    const statuses = await Promise.all(
      [shop.owner, shop.admin, shop.analyst, shop.support, shop.developer].map(async (user) => {
        const response = await env.app.inject({
          method: "GET",
          url: "/v1/disputes",
          headers: await user.headers(),
        });
        return response.statusCode;
      }),
    );

    expect(statuses).toEqual([200, 200, 200, 200, 403]);
  });
});

describe("the ledger export", () => {
  test("shows a payout without a payment, and says which payout and which dispute", async () => {
    const shop = await createShop();
    const payment = await createPaidPayment(env, shop.developer, 1000);
    const payout = await makePayout(shop.owner, { amount_minor: 100 });
    const disputeId = await env.simulator.openDispute(payment.provider_payment_id, {
      amount: 200,
    });
    await env.runInbox();

    const response = await env.app.inject({
      method: "GET",
      url: "/v1/exports/ledger.csv",
      headers: await shop.analyst.headers(),
    });

    expect(response.statusCode).toBe(200);
    const [header, ...rows] = response.body
      .replace(/^\uFEFF/, "")
      .trim()
      .split("\r\n")
      .map((line) => line.split(","));
    const column = (name: string) => header?.indexOf(name) ?? -1;
    const payoutRows = rows.filter((row) => row[column("kind")] === "payout_paid");
    const disputeRows = rows.filter((row) => row[column("kind")] === "dispute_withdrawn");
    expect(payoutRows).toHaveLength(2);
    expect(payoutRows.every((row) => row[column("payment_id")] === "")).toBe(true);
    expect(payoutRows.every((row) => row[column("payout_id")] === payout.json.data.id)).toBe(true);
    expect(disputeRows).toHaveLength(2);
    expect(disputeRows.every((row) => row[column("payment_id")] === payment.id)).toBe(true);
    expect(disputeId).toMatch(/^dp_/);
    expect(new Set(disputeRows.map((row) => row[column("dispute_id")])).size).toBe(1);
  });
});
