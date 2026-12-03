import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { setMerchantScope, withTransaction } from "../../src/db/tenant.ts";
import {
  createEventsEnvironment,
  type EventsEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";
import {
  adminInMerchant,
  count,
  createPaidPayment,
  createPayment,
  ledgerSum,
  merchantBalance,
  paymentDetail,
  requestRefund,
} from "./flows.ts";

let env: EventsEnvironment;
let merchant: TestMerchant;
let otherMerchant: TestMerchant;
let owner: TestUser;
let developer: TestUser;
let outsider: TestUser;

beforeAll(async () => {
  env = await createEventsEnvironment();
  merchant = await env.createMerchant();
  otherMerchant = await env.createMerchant();
  owner = await env.createUser();
  developer = await env.createUser();
  outsider = await env.createUser();
  await env.addMember(merchant, owner, "owner");
  await env.addMember(merchant, developer, "developer");
  await env.addMember(otherMerchant, outsider, "owner");
});

afterAll(async () => {
  await env.close();
});

beforeEach(async () => {
  await env.simulator.setDelivery({ mode: "immediate" });
  await env.simulator.setNextRefundStatus("succeeded");
  await env.runInbox();
});

describe("refunding a paid payment", () => {
  test("in full: the refund succeeds and the ledger undoes the capture", async () => {
    const payment = await createPaidPayment(env, owner);
    const balanceBefore = await merchantBalance(env, merchant.id);

    const response = await requestRefund(env, owner, payment.id, { amount_minor: 1050 });
    const full = await paymentDetail(env, owner, payment.id);

    expect(response.statusCode).toBe(201);
    expect(response.json().data).toMatchObject({ status: "succeeded", amount_minor: 1050 });
    expect(response.json().data.provider_refund_id).toMatch(/^re_/);
    // The payment itself stays paid; the refund is its own record.
    expect(full.status).toBe("paid");
    expect(full.refunded_minor).toBe(1050);
    expect(full.ledger_entries).toMatchObject([
      { kind: "payment_captured", account: "provider_receivable", direction: "debit" },
      { kind: "payment_captured", account: "merchant_balance", direction: "credit" },
      { kind: "payment_refunded", account: "merchant_balance", direction: "debit" },
      { kind: "payment_refunded", account: "provider_receivable", direction: "credit" },
    ]);
    expect(await merchantBalance(env, merchant.id)).toBe(balanceBefore - 1050);
    expect(await ledgerSum(env)).toBe(0);
  });

  test("in parts: two partial refunds are two ledger transactions", async () => {
    const payment = await createPaidPayment(env, owner);

    const first = await requestRefund(env, owner, payment.id, { amount_minor: 400 });
    const second = await requestRefund(env, owner, payment.id, {
      amount_minor: 650,
      reason: "requested_by_customer",
    });
    const full = await paymentDetail(env, owner, payment.id);

    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    expect(full.refunded_minor).toBe(1050);
    expect(full.refunds).toHaveLength(2);
    expect(
      await count(
        env,
        `SELECT count(*)::int AS count FROM ledger_transactions
         WHERE payment_id = $1 AND kind = 'payment_refunded'`,
        [payment.id],
      ),
    ).toBe(2);
    expect(await ledgerSum(env)).toBe(0);
  });

  test("leaves an audit record naming who asked", async () => {
    const payment = await createPaidPayment(env, owner);

    const refund = (await requestRefund(env, owner, payment.id, { amount_minor: 100 })).json().data;

    const audit = await env.admin.query(
      "SELECT actor_user_id, action, detail FROM audit_log WHERE target = $1",
      [refund.id],
    );
    expect(audit.rows).toEqual([
      {
        actor_user_id: owner.id,
        action: "refund.requested",
        detail: { payment_id: payment.id, amount_minor: 100, reason: null },
      },
    ]);
  });
});

describe("a refund can never exceed what is left of the payment", () => {
  test("a refund larger than the payment is refused", async () => {
    const payment = await createPaidPayment(env, owner);

    const response = await requestRefund(env, owner, payment.id, { amount_minor: 1051 });

    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe("refund_exceeds_payment");
  });

  test("a second refund larger than the remainder is refused", async () => {
    const payment = await createPaidPayment(env, owner);
    await requestRefund(env, owner, payment.id, { amount_minor: 1000 });

    const response = await requestRefund(env, owner, payment.id, { amount_minor: 51 });

    expect(response.statusCode).toBe(422);
    expect((await paymentDetail(env, owner, payment.id)).refunded_minor).toBe(1000);
  });

  test("ten refunds asked for at once, each for most of the payment: one goes through", async () => {
    const payment = await createPaidPayment(env, owner);
    const refundsBefore = await env.simulator.refundCount();

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        requestRefund(env, owner, payment.id, { amount_minor: 600 }),
      ),
    );

    const statuses = responses.map((response) => response.statusCode).sort();
    expect(statuses).toEqual([201, 422, 422, 422, 422, 422, 422, 422, 422, 422]);
    expect(await env.simulator.refundCount()).toBe(refundsBefore + 1);
    expect((await paymentDetail(env, owner, payment.id)).refunded_minor).toBe(600);
    expect(await ledgerSum(env)).toBe(0);
  });

  test("direct SQL as the API's role cannot over-refund either", async () => {
    const payment = await createPaidPayment(env, owner);

    const attempt = withTransaction(env.appPool, async (client) => {
      await setMerchantScope(client, merchant.id);
      await client.query(
        `INSERT INTO refunds (merchant_id, payment_id, amount_minor, currency, idempotency_key, created_by)
         VALUES ($1, $2, 1051, 'EUR', $3, $4)`,
        [merchant.id, payment.id, randomUUID(), owner.id],
      );
    });

    await expect(attempt).rejects.toThrow(/would exceed its amount/);
  });

  test("a payment that is not paid cannot be refunded", async () => {
    const payment = await createPayment(env, owner);

    const response = await requestRefund(env, owner, payment.id, { amount_minor: 100 });

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("payment_not_refundable");
  });
});

describe("the same refund request twice", () => {
  test("returns the same refund and refunds once at the provider", async () => {
    const payment = await createPaidPayment(env, owner);
    const key = randomUUID();
    const refundsBefore = await env.simulator.refundCount();

    const first = await requestRefund(env, owner, payment.id, { amount_minor: 300 }, key);
    const second = await requestRefund(env, owner, payment.id, { amount_minor: 300 }, key);

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(200);
    expect(second.json().data).toEqual(first.json().data);
    expect(await env.simulator.refundCount()).toBe(refundsBefore + 1);
    expect((await paymentDetail(env, owner, payment.id)).refunded_minor).toBe(300);
  });

  test("the same key with a different amount is an error", async () => {
    const payment = await createPaidPayment(env, owner);
    const key = randomUUID();
    await requestRefund(env, owner, payment.id, { amount_minor: 300 }, key);

    const second = await requestRefund(env, owner, payment.id, { amount_minor: 301 }, key);

    expect(second.statusCode).toBe(422);
    expect(second.json().error.code).toBe("idempotency_key_reused");
  });

  test("one key on two payments at once makes one refund and a key-reuse error", async () => {
    // Different payments lock different rows, so the two run concurrently and
    // neither sees the other's not-yet-committed refund; the unique key is the
    // last line of defence, and the loser must still be a clean 422.
    const first = await createPaidPayment(env, owner);
    const second = await createPaidPayment(env, owner);
    const key = randomUUID();
    const refundsBefore = await env.simulator.refundCount();

    const [a, b] = await Promise.all([
      requestRefund(env, owner, first.id, { amount_minor: 200 }, key),
      requestRefund(env, owner, second.id, { amount_minor: 200 }, key),
    ]);

    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([201, 422]);
    const loser = a.statusCode === 422 ? a : b;
    expect(loser.json().error.code).toBe("idempotency_key_reused");
    expect(await env.simulator.refundCount()).toBe(refundsBefore + 1);
  });

  test("ten simultaneous requests with one key refund once", async () => {
    const payment = await createPaidPayment(env, owner);
    const key = randomUUID();
    const refundsBefore = await env.simulator.refundCount();

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        requestRefund(env, owner, payment.id, { amount_minor: 300 }, key),
      ),
    );

    const ids = new Set(responses.map((response) => response.json().data?.id));
    expect(responses.every((r) => r.statusCode === 201 || r.statusCode === 200)).toBe(true);
    expect(ids.size).toBe(1);
    expect(await env.simulator.refundCount()).toBe(refundsBefore + 1);
    expect((await paymentDetail(env, owner, payment.id)).refunded_minor).toBe(300);
    expect(await ledgerSum(env)).toBe(0);
  });
});

describe("who may refund", () => {
  test("a developer may take payments but not refund them", async () => {
    const payment = await createPaidPayment(env, owner);

    const response = await requestRefund(env, developer, payment.id, { amount_minor: 100 });

    expect(response.statusCode).toBe(403);
  });

  test("an owner without a recent second factor is refused", async () => {
    const payment = await createPaidPayment(env, owner);

    const response = await env.app.inject({
      method: "POST",
      url: `/v1/payments/${payment.id}/refunds`,
      headers: { ...(await owner.headers()), "idempotency-key": randomUUID() },
      payload: { amount_minor: 100 },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("step_up_required");
    expect((await paymentDetail(env, owner, payment.id)).refunds).toEqual([]);
  });

  test("another merchant's payment is not found", async () => {
    const payment = await createPaidPayment(env, owner);

    const response = await requestRefund(env, outsider, payment.id, { amount_minor: 100 });
    const listed = await env.app.inject({
      method: "GET",
      url: `/v1/payments/${payment.id}/refunds`,
      headers: await outsider.headers(),
    });

    expect(response.statusCode).toBe(404);
    expect(listed.statusCode).toBe(404);
  });

  test.each([
    ["an extra field", { amount_minor: 100, merchant_id: randomUUID() }],
    ["a status", { amount_minor: 100, status: "succeeded" }],
    ["a decimal amount", { amount_minor: 10.5 }],
    ["a zero amount", { amount_minor: 0 }],
    ["an unknown reason", { amount_minor: 100, reason: "because" }],
  ])("a body with %s is refused", async (_case, body) => {
    const payment = await createPaidPayment(env, owner);

    const response = await requestRefund(env, owner, payment.id, body);

    expect(response.statusCode).toBe(400);
  });
});

describe("when the provider does not answer", () => {
  test("the refund waits, and the same key finishes it with one refund at the provider", async () => {
    const payment = await createPaidPayment(env, owner);
    const key = randomUUID();
    const refundsBefore = await env.simulator.refundCount();
    await env.simulator.failNextRequests(1);

    const first = await requestRefund(env, owner, payment.id, { amount_minor: 500 }, key);
    const waiting = (await paymentDetail(env, owner, payment.id)).refunds;
    const retried = await requestRefund(env, owner, payment.id, { amount_minor: 500 }, key);

    expect(first.statusCode).toBe(503);
    expect(first.json().error.code).toBe("provider_unavailable");
    expect(waiting).toMatchObject([{ status: "created", provider_refund_id: null }]);
    expect(retried.statusCode).toBe(201);
    expect(retried.json().data).toMatchObject({ id: waiting[0].id, status: "succeeded" });
    expect(await env.simulator.refundCount()).toBe(refundsBefore + 1);
    expect(await ledgerSum(env)).toBe(0);
  });

  test("while it waits, its amount is reserved against the payment", async () => {
    const payment = await createPaidPayment(env, owner);
    await env.simulator.failNextRequests(1);
    await requestRefund(env, owner, payment.id, { amount_minor: 1000 });

    const second = await requestRefund(env, owner, payment.id, { amount_minor: 100 });

    expect(second.statusCode).toBe(422);
    expect(second.json().error.code).toBe("refund_exceeds_payment");
  });
});

describe("a refund that settles later", () => {
  test("is pending and not booked, then booked when the provider says it succeeded", async () => {
    const payment = await createPaidPayment(env, owner);
    await env.simulator.setNextRefundStatus("pending");

    const response = await requestRefund(env, owner, payment.id, { amount_minor: 250 });
    const refund = response.json().data;
    await env.runInbox();
    const whilePending = await paymentDetail(env, owner, payment.id);
    await env.simulator.setRefundStatus(refund.provider_refund_id, "succeeded");
    await env.runInbox();
    const settled = await paymentDetail(env, owner, payment.id);

    expect(refund.status).toBe("pending");
    expect(whilePending.refunded_minor).toBe(0);
    expect(whilePending.ledger_entries).toHaveLength(2);
    expect(settled.refunds).toMatchObject([{ id: refund.id, status: "succeeded" }]);
    expect(settled.refunded_minor).toBe(250);
    expect(settled.ledger_entries).toHaveLength(4);
    expect(await ledgerSum(env)).toBe(0);
  });

  test("when it fails instead, nothing is booked and its amount can be refunded again", async () => {
    const payment = await createPaidPayment(env, owner);
    await env.simulator.setNextRefundStatus("pending");
    const refund = (await requestRefund(env, owner, payment.id, { amount_minor: 1050 })).json()
      .data;

    await env.simulator.setRefundStatus(refund.provider_refund_id, "failed");
    await env.runInbox();
    await env.simulator.setNextRefundStatus("succeeded");
    const again = await requestRefund(env, owner, payment.id, { amount_minor: 1050 });
    const full = await paymentDetail(env, owner, payment.id);

    expect(full.refunds.map((r: { status: string }) => r.status)).toEqual(["failed", "succeeded"]);
    expect(again.statusCode).toBe(201);
    expect(full.refunded_minor).toBe(1050);
    expect(await ledgerSum(env)).toBe(0);
  });

  test("the provider's notification can arrive before our own record of its answer", async () => {
    // The API has written the refund and has not yet stored the provider's
    // id: exactly the state between its two transactions.
    const payment = await createPaidPayment(env, owner);
    const inserted = await adminInMerchant<{ id: string }>(
      env,
      merchant.id,
      `INSERT INTO refunds (merchant_id, payment_id, amount_minor, currency, idempotency_key, created_by)
       VALUES ($1, $2, 200, 'EUR', $3, $4) RETURNING id`,
      [merchant.id, payment.id, randomUUID(), owner.id],
    );
    const refundId = inserted.rows[0]?.id ?? "";

    // The provider creates it and notifies at once; the inbox runs first.
    const atProvider = await env.provider.createRefund({
      idempotencyKey: `refund:${refundId}`,
      providerPaymentId: payment.provider_payment_id,
      amountMinor: 200,
      reason: undefined,
      refundId,
      paymentId: payment.id,
    });
    await env.runInbox();
    const full = await paymentDetail(env, owner, payment.id);

    expect(full.refunds).toMatchObject([
      { id: refundId, status: "succeeded", provider_refund_id: atProvider.id },
    ]);
    expect(full.refunded_minor).toBe(200);
    expect(await ledgerSum(env)).toBe(0);
  });
});

describe("the database refuses a refund that does not add up", () => {
  async function pendingRefund(): Promise<{ refundId: string; paymentId: string }> {
    const payment = await createPaidPayment(env, owner);
    await env.simulator.setNextRefundStatus("pending");
    const refund = (await requestRefund(env, owner, payment.id, { amount_minor: 300 })).json().data;
    return { refundId: refund.id, paymentId: payment.id };
  }

  test("a refund cannot be committed as succeeded without its ledger transaction", async () => {
    const { refundId } = await pendingRefund();

    const attempt = withTransaction(env.appPool, async (client) => {
      await setMerchantScope(client, merchant.id);
      await client.query("UPDATE refunds SET status = 'succeeded' WHERE id = $1", [refundId]);
    });

    await expect(attempt).rejects.toThrow(/succeeded but has no ledger transaction/);
  });

  test("a ledger transaction cannot be booked for a refund that did not succeed", async () => {
    const { refundId, paymentId } = await pendingRefund();

    const attempt = withTransaction(env.appPool, async (client) => {
      await setMerchantScope(client, merchant.id);
      const accounts = await client.query<{ id: string }>(
        "SELECT id FROM ledger_accounts ORDER BY type",
      );
      const transaction = await client.query<{ id: string }>(
        `INSERT INTO ledger_transactions (merchant_id, payment_id, refund_id, kind, currency)
         VALUES ($1, $2, $3, 'payment_refunded', 'EUR') RETURNING id`,
        [merchant.id, paymentId, refundId],
      );
      await client.query(
        `INSERT INTO ledger_entries (transaction_id, merchant_id, account_id, direction, amount_minor)
         VALUES ($1, $2, $3, 'debit', 300), ($1, $2, $4, 'credit', 300)`,
        [transaction.rows[0]?.id, merchant.id, accounts.rows[0]?.id, accounts.rows[1]?.id],
      );
    });

    await expect(attempt).rejects.toThrow(/does not match its refund/);
  });

  test.each([
    ["reopen a failed refund", "failed", "pending"],
    ["undo a succeeded refund", "succeeded", "failed"],
  ])("it cannot %s", async (_case, from, to) => {
    const payment = await createPaidPayment(env, owner);
    await env.simulator.setNextRefundStatus(from === "failed" ? "pending" : "succeeded");
    const refund = (await requestRefund(env, owner, payment.id, { amount_minor: 300 })).json().data;
    if (from === "failed") {
      await env.simulator.setRefundStatus(refund.provider_refund_id, "failed");
      await env.runInbox();
    }

    const attempt = withTransaction(env.appPool, async (client) => {
      await setMerchantScope(client, merchant.id);
      await client.query("UPDATE refunds SET status = $2 WHERE id = $1", [refund.id, to]);
    });

    await expect(attempt).rejects.toThrow(/refund status cannot go from/);
  });

  test.each([
    ["change a refund's amount", "UPDATE refunds SET amount_minor = 1"],
    ["delete a refund", "DELETE FROM refunds"],
  ])("the API's role cannot %s", async (_case, sql) => {
    const attempt = withTransaction(env.appPool, async (client) => {
      await setMerchantScope(client, merchant.id);
      await client.query(sql);
    });

    await expect(attempt).rejects.toThrow(/permission denied/);
  });

  test("one merchant cannot read another's refunds", async () => {
    const payment = await createPaidPayment(env, owner);
    await requestRefund(env, owner, payment.id, { amount_minor: 100 });

    const visible = await withTransaction(env.appPool, async (client) => {
      await setMerchantScope(client, otherMerchant.id);
      return client.query("SELECT id FROM refunds");
    });

    expect(visible.rowCount).toBe(0);
  });
});
