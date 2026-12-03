import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { setMerchantScope, withTransaction } from "../../src/db/tenant.ts";
import { ALERT_MESSAGES } from "../../src/shared/alert-messages.ts";
import { reconcile } from "../../src/worker/reconcile.ts";
import {
  createEventsEnvironment,
  type EventsEnvironment,
  ORPHAN_AFTER_SECONDS,
  REFUND_AFTER_SECONDS,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";
import {
  adminInMerchant,
  count,
  createPaidPayment,
  createPayment,
  ledgerSum,
  paymentDetail,
  requestRefund,
} from "./flows.ts";

let env: EventsEnvironment;
let merchant: TestMerchant;
let owner: TestUser;

/** The events published for one payment or refund, as "type" strings in order. */
function publishedFor(aggregateId: string): string[] {
  return env.published.filter((event) => event.aggregateId === aggregateId).map((e) => e.type);
}

/** Creates a payment while the provider is down: it stays `created` here. */
async function createUnconfirmedPayment(
  by: TestUser = owner,
  of: TestMerchant = merchant,
): Promise<string> {
  await env.simulator.failNextRequests(1);
  const key = randomUUID();
  await env.app.inject({
    method: "POST",
    url: "/v1/payments",
    headers: { ...(await by.headers()), "idempotency-key": key },
    payload: { amount_minor: 900, currency: "EUR", description: "Order 9" },
  });
  const local = await env.admin.query<{ id: string }>(
    "SELECT resource_id AS id FROM idempotency_keys WHERE merchant_id = $1 AND key = $2",
    [of.id, key],
  );
  return local.rows[0]?.id ?? "";
}

/** A refund the API wrote and never finished: no answer from the provider recorded. */
async function insertUnfinishedRefund(paymentId: string, amountMinor: number): Promise<string> {
  const inserted = await adminInMerchant<{ id: string }>(
    env,
    merchant.id,
    `INSERT INTO refunds (merchant_id, payment_id, amount_minor, currency, idempotency_key, created_by)
     VALUES ($1, $2, $3, 'EUR', $4, $5) RETURNING id`,
    [merchant.id, paymentId, amountMinor, randomUUID(), owner.id],
  );
  return inserted.rows[0]?.id ?? "";
}

async function ageRefund(refundId: string, seconds: number): Promise<void> {
  await env.admin.query(
    "UPDATE refunds SET created_at = now() - make_interval(secs => $2) WHERE id = $1",
    [refundId, seconds],
  );
}

beforeAll(async () => {
  env = await createEventsEnvironment();
  merchant = await env.createMerchant();
  owner = await env.createUser();
  await env.addMember(merchant, owner, "owner");
});

afterAll(async () => {
  await env.close();
});

beforeEach(async () => {
  await env.simulator.setDelivery({ mode: "immediate" });
  await env.simulator.setNextRefundStatus("succeeded");
  await env.simulator.failNextRequests(0);
  env.failNextPublishes(0);
  // Start every test with empty queues.
  await env.runInbox();
  await env.runOutbox();
});

describe("the outbox", () => {
  test("every status change of a payment is published once, in order", async () => {
    const payment = await createPaidPayment(env, owner);

    const first = await env.runOutbox();
    const second = await env.runOutbox();

    expect(first).toEqual({ published: 3, failed: 0 });
    expect(second).toEqual({ published: 0, failed: 0 });
    expect(publishedFor(payment.id)).toEqual(["payment.created", "payment.open", "payment.paid"]);
    const paid = env.published.find(
      (e) => e.aggregateId === payment.id && e.type === "payment.paid",
    );
    expect(paid).toMatchObject({
      merchantId: merchant.id,
      aggregateType: "payment",
      payload: {
        payment_id: payment.id,
        from_status: "open",
        to_status: "paid",
        amount_minor: 1050,
        currency: "EUR",
        source: "webhook",
      },
    });
  });

  test("a refund publishes its own events", async () => {
    const payment = await createPaidPayment(env, owner);
    await env.simulator.setNextRefundStatus("pending");
    const refund = (await requestRefund(env, owner, payment.id, { amount_minor: 300 })).json().data;
    await env.simulator.setRefundStatus(refund.provider_refund_id, "succeeded");
    await env.runInbox();

    await env.runOutbox();

    expect(publishedFor(refund.id)).toEqual([
      "refund.created",
      "refund.pending",
      "refund.succeeded",
    ]);
  });

  test("a change that was rolled back publishes nothing", async () => {
    const payment = await createPayment(env, owner);
    await env.runOutbox();
    const queuedBefore = await count(env, "SELECT count(*)::int AS count FROM outbox_events");

    // A real change, as the worker makes one: the status, then its event.
    const attempt = withTransaction(env.systemPool, async (client) => {
      await setMerchantScope(client, merchant.id);
      await client.query(
        "UPDATE payments SET status = 'expired', version = version + 1 WHERE id = $1",
        [payment.id],
      );
      await client.query(
        `INSERT INTO payment_events (payment_id, merchant_id, from_status, to_status, source)
         VALUES ($1, $2, 'open', 'expired', 'provider')`,
        [payment.id, merchant.id],
      );
      throw new Error("something went wrong after the change");
    });

    await expect(attempt).rejects.toThrow("something went wrong");
    expect(await count(env, "SELECT count(*)::int AS count FROM outbox_events")).toBe(queuedBefore);
    expect(await env.runOutbox()).toEqual({ published: 0, failed: 0 });
  });

  test("when publishing fails the events stay queued and go out later, in order", async () => {
    const payment = await createPaidPayment(env, owner);
    env.failNextPublishes(1);

    const down = await env.runOutbox();
    const queued = await count(
      env,
      "SELECT count(*)::int AS count FROM outbox_events WHERE published_at IS NULL",
    );
    const up = await env.runOutbox();

    // The first failure ends the run: the bus is down, the rest would fail too.
    expect(down).toEqual({ published: 0, failed: 1 });
    expect(queued).toBe(3);
    expect(up).toEqual({ published: 3, failed: 0 });
    expect(publishedFor(payment.id)).toEqual(["payment.created", "payment.open", "payment.paid"]);
  });

  test("ten workers publishing at once publish each event once", async () => {
    const payment = await createPaidPayment(env, owner);

    const summaries = await Promise.all(Array.from({ length: 10 }, () => env.runOutbox()));

    expect(summaries.reduce((total, summary) => total + summary.published, 0)).toBe(3);
    expect(publishedFor(payment.id).sort()).toEqual([
      "payment.created",
      "payment.open",
      "payment.paid",
    ]);
  });

  test("a later event never overtakes an earlier unpublished one for the same payment", async () => {
    const payment = await createPaidPayment(env, owner);
    // The earliest event is stuck in the future (a backoff that has not elapsed),
    // the two behind it are due now.
    await env.admin.query(
      `UPDATE outbox_events SET next_attempt_at = now() + interval '1 hour'
       WHERE id = (SELECT min(id) FROM outbox_events WHERE aggregate_id = $1)`,
      [payment.id],
    );

    const blocked = await env.runOutbox();
    // Let the earliest become due; now the whole aggregate can drain, in order.
    await env.admin.query(
      "UPDATE outbox_events SET next_attempt_at = now() WHERE aggregate_id = $1",
      [payment.id],
    );
    const drained = await env.runOutbox();

    // Nothing went out while the earliest was held: the later two waited for it.
    expect(blocked.published).toBe(0);
    expect(drained.published).toBe(3);
    expect(publishedFor(payment.id)).toEqual(["payment.created", "payment.open", "payment.paid"]);
  });

  test("a status change cannot be recorded for a payment the session cannot see", async () => {
    const payment = await createPayment(env, owner);
    const elsewhere = await env.createMerchant();

    // The event trigger fails closed rather than lose the event silently.
    const attempt = withTransaction(env.systemPool, async (client) => {
      await setMerchantScope(client, elsewhere.id);
      await client.query(
        `INSERT INTO payment_events (payment_id, merchant_id, from_status, to_status, source)
         VALUES ($1, $2, 'open', 'expired', 'webhook')`,
        [payment.id, elsewhere.id],
      );
    });

    await expect(attempt).rejects.toThrow();
  });
});

describe("reconciliation: a notification that never arrives", () => {
  test("a payment paid at the provider becomes paid here anyway", async () => {
    const payment = await createPayment(env, owner);
    // Held and never released: the notification is lost.
    await env.simulator.setDelivery({ mode: "held" });
    await env.simulator.setStatus(payment.provider_payment_id, "paid");
    await env.runInbox();
    const before = (await paymentDetail(env, owner, payment.id)).status;

    const summary = await env.runReconcile();
    const full = await paymentDetail(env, owner, payment.id);

    expect(before).toBe("open");
    expect(summary.payments_changed).toBeGreaterThanOrEqual(1);
    expect(full.status).toBe("paid");
    expect(full.events.at(-1)).toMatchObject({ to_status: "paid", source: "reconciliation" });
    expect(full.ledger_entries).toHaveLength(2);
    expect(await ledgerSum(env)).toBe(0);
  });

  test("when the lost notification turns up afterwards, nothing is booked twice", async () => {
    const payment = await createPayment(env, owner);
    await env.simulator.setDelivery({ mode: "held" });
    await env.simulator.setStatus(payment.provider_payment_id, "paid");
    await env.runReconcile();

    await env.simulator.flush();
    const summary = await env.runInbox();

    expect(summary.processed).toBeGreaterThanOrEqual(1);
    expect(
      await count(
        env,
        "SELECT count(*)::int AS count FROM ledger_transactions WHERE payment_id = $1",
        [payment.id],
      ),
    ).toBe(1);
    expect(await ledgerSum(env)).toBe(0);
  });

  test("running it again changes nothing", async () => {
    const payment = await createPayment(env, owner);
    await env.simulator.setDelivery({ mode: "held" });
    await env.simulator.setStatus(payment.provider_payment_id, "expired");
    await env.runReconcile();

    const again = await env.runReconcile();

    expect(again.payments_changed).toBe(0);
    expect((await paymentDetail(env, owner, payment.id)).status).toBe("expired");
  });

  test("when the provider is down it reports the failure and changes nothing", async () => {
    const payment = await createPayment(env, owner);
    await env.simulator.setDelivery({ mode: "held" });
    await env.simulator.setStatus(payment.provider_payment_id, "paid");
    await env.simulator.failNextRequests(100);

    const summary = await env.runReconcile();

    expect(summary.errors).toBe(1);
    expect(summary.payments_changed).toBe(0);
    expect((await paymentDetail(env, owner, payment.id)).status).toBe("open");
  });
});

describe("reconciliation: a payment the provider never confirmed", () => {
  test("is left alone while the provider could still be holding a payable page", async () => {
    const paymentId = await createUnconfirmedPayment();

    const summary = await env.runReconcile();

    expect(summary.orphans_failed).toBe(0);
    expect((await paymentDetail(env, owner, paymentId)).status).toBe("created");
  });

  test("is closed as failed once that page must have lapsed", async () => {
    const paymentId = await createUnconfirmedPayment();
    await env.admin.query(
      `UPDATE payments SET created_at = now() - make_interval(secs => $2), version = version + 1
       WHERE id = $1`,
      [paymentId, ORPHAN_AFTER_SECONDS + 1],
    );

    const summary = await env.runReconcile();
    const full = await paymentDetail(env, owner, paymentId);

    expect(summary.orphans_failed).toBe(1);
    expect(full.status).toBe("failed");
    expect(full.events.at(-1)).toMatchObject({
      from_status: "created",
      to_status: "failed",
      source: "reconciliation",
    });
    expect(full.ledger_entries).toEqual([]);
  });
});

describe("reconciliation: one merchant's backlog", () => {
  async function ageOrphan(paymentId: string, seconds: number): Promise<void> {
    await env.admin.query(
      `UPDATE payments SET created_at = now() - make_interval(secs => $2), version = version + 1
       WHERE id = $1`,
      [paymentId, seconds],
    );
  }

  test("does not fill a run: every merchant's oldest row is taken first (F16)", async () => {
    const other = await env.createMerchant();
    const otherOwner = await env.createUser();
    await env.addMember(other, otherOwner, "owner");
    const backlog = [];
    for (let index = 0; index < 3; index += 1) {
      const id = await createUnconfirmedPayment();
      await ageOrphan(id, ORPHAN_AFTER_SECONDS + 1000 + index);
      backlog.push(id);
    }
    const newer = await createUnconfirmedPayment(otherOwner, other);
    await ageOrphan(newer, ORPHAN_AFTER_SECONDS + 1);

    // A run with room for two rows: one each, not the busy merchant's two oldest.
    const summary = await reconcile(
      env.systemPool,
      env.provider,
      {
        limit: 2,
        paymentStaleSeconds: 86_400,
        orphanAfterSeconds: ORPHAN_AFTER_SECONDS,
        refundAfterSeconds: REFUND_AFTER_SECONDS,
      },
      () => {},
    );

    expect(summary.orphans_failed).toBe(2);
    expect((await paymentDetail(env, otherOwner, newer)).status).toBe("failed");
    const stillOpen = await env.admin.query(
      "SELECT 1 FROM payments WHERE id = ANY($1) AND status = 'created'",
      [backlog],
    );
    expect(stillOpen.rowCount).toBe(2);
    await env.runReconcile();
  });
});

describe("reconciliation: a payment that failed asynchronously (H8)", () => {
  /** One run, and the ids of the payments it reported as failed here but paid. */
  async function reconcileAndListReported() {
    const reported: unknown[] = [];
    const summary = await reconcile(
      env.systemPool,
      env.provider,
      {
        limit: 100,
        paymentStaleSeconds: 0,
        orphanAfterSeconds: ORPHAN_AFTER_SECONDS,
        refundAfterSeconds: REFUND_AFTER_SECONDS,
      },
      (detail, message) => {
        if (message === ALERT_MESSAGES.failedButPaid) {
          reported.push(detail.payment_id);
        }
      },
    );
    return { summary, reported };
  }

  test("is reported when the provider says it was paid after all, and is not reopened", async () => {
    const payment = await createPayment(env, owner);
    await env.simulator.setStatus(payment.provider_payment_id, "pending");
    await env.simulator.failAsyncPayment(payment.provider_payment_id);
    await env.runInbox();
    expect((await paymentDetail(env, owner, payment.id)).status).toBe("failed");
    // The provider is paid after all (the failure was false); its news is held.
    await env.simulator.setDelivery({ mode: "held" });
    await env.simulator.setStatus(payment.provider_payment_id, "paid");

    const { summary, reported } = await reconcileAndListReported();

    expect(summary.failures_rechecked).toBeGreaterThanOrEqual(1);
    expect(reported).toContain(payment.id);
    expect((await paymentDetail(env, owner, payment.id)).status).toBe("failed");
  });

  test("a failure the provider still agrees with is checked and not reported", async () => {
    const payment = await createPayment(env, owner);
    await env.simulator.setStatus(payment.provider_payment_id, "pending");
    await env.simulator.failAsyncPayment(payment.provider_payment_id);
    await env.runInbox();

    const { summary, reported } = await reconcileAndListReported();

    // The previous test's payment may be reported again; this one must not be.
    expect(summary.failures_rechecked).toBeGreaterThanOrEqual(1);
    expect(reported).not.toContain(payment.id);
    expect((await paymentDetail(env, owner, payment.id)).status).toBe("failed");
  });
});

describe("reconciliation: a refund the API never finished", () => {
  test("is adopted when the provider did make it", async () => {
    const payment = await createPaidPayment(env, owner);
    const refundId = await insertUnfinishedRefund(payment.id, 400);
    // The provider made the refund; our record of its answer was lost, and so
    // was its notification.
    await env.simulator.setDelivery({ mode: "held" });
    const atProvider = await env.provider.createRefund({
      idempotencyKey: `refund:${refundId}`,
      providerPaymentId: payment.provider_payment_id,
      amountMinor: 400,
      reason: undefined,
      refundId,
      paymentId: payment.id,
    });
    await ageRefund(refundId, REFUND_AFTER_SECONDS + 1);
    const refundsAtProvider = await env.simulator.refundCount();

    const summary = await env.runReconcile();
    const full = await paymentDetail(env, owner, payment.id);

    expect(summary.refunds_changed).toBe(1);
    expect(full.refunds).toMatchObject([
      { id: refundId, status: "succeeded", provider_refund_id: atProvider.id },
    ]);
    expect(full.refunded_minor).toBe(400);
    // Looked for, never sent again.
    expect(await env.simulator.refundCount()).toBe(refundsAtProvider);
    expect(await ledgerSum(env)).toBe(0);
  });

  test("is closed as failed when the provider never received it, freeing its amount", async () => {
    const payment = await createPaidPayment(env, owner);
    const refundId = await insertUnfinishedRefund(payment.id, 1050);
    await ageRefund(refundId, REFUND_AFTER_SECONDS + 1);
    const refundsAtProvider = await env.simulator.refundCount();

    const summary = await env.runReconcile();
    const again = await requestRefund(env, owner, payment.id, { amount_minor: 1050 });
    const full = await paymentDetail(env, owner, payment.id);

    expect(summary.refunds_changed).toBe(1);
    expect(full.refunds[0]).toMatchObject({ id: refundId, status: "failed" });
    expect(again.statusCode).toBe(201);
    expect(await env.simulator.refundCount()).toBe(refundsAtProvider + 1);
    expect(full.refunded_minor).toBe(1050);
  });

  test("is left to the API while the API may still be working on it", async () => {
    const payment = await createPaidPayment(env, owner);
    const refundId = await insertUnfinishedRefund(payment.id, 100);

    const summary = await env.runReconcile();

    expect(summary.refunds_checked).toBe(0);
    expect((await paymentDetail(env, owner, payment.id)).refunds).toMatchObject([
      { id: refundId, status: "created" },
    ]);
  });

  test("a pending refund whose notification was lost is settled", async () => {
    const payment = await createPaidPayment(env, owner);
    await env.simulator.setNextRefundStatus("pending");
    const refund = (await requestRefund(env, owner, payment.id, { amount_minor: 150 })).json().data;
    await env.runInbox();
    await env.simulator.setDelivery({ mode: "held" });
    await env.simulator.setRefundStatus(refund.provider_refund_id, "succeeded");

    const summary = await env.runReconcile();
    const full = await paymentDetail(env, owner, payment.id);

    expect(summary.refunds_changed).toBe(1);
    expect(full.refunds).toMatchObject([{ id: refund.id, status: "succeeded" }]);
    expect(full.refunded_minor).toBe(150);
    expect(await ledgerSum(env)).toBe(0);
  });
});
