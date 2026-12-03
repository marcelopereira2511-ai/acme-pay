import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { withTransaction } from "../../src/db/tenant.ts";
import {
  createEventsEnvironment,
  type EventsEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";
import {
  adminInMerchant,
  createPaidPayment,
  createPayment,
  inboxRecord,
  ledgerSum,
  merchantBalance,
  paymentDetail,
  requestRefund,
  sessionObject,
} from "./flows.ts";

// F13: the inbox is written by the internet-facing receiver's role. If that role
// is taken over, or the signing secret leaks, a forged row is believed. The worker
// therefore asks the provider before it books a capture or a refund's ledger entry.

let env: EventsEnvironment;
let merchant: TestMerchant;
let owner: TestUser;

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
  await env.runInbox();
});

/** Writes a row the way the receiver's database role can, without any signature. */
async function forgeInboxRow(type: string, object: Record<string, unknown>): Promise<string> {
  const eventId = `evt_${randomUUID().replaceAll("-", "")}`;
  await withTransaction(env.webhookPool, (client) =>
    client.query(
      `INSERT INTO webhook_inbox (provider_event_id, event_type, payload, provider_created_at)
       VALUES ($1, $2, $3, now())`,
      [eventId, type, JSON.stringify({ object })],
    ),
  );
  return eventId;
}

describe("a forged event that says a payment was paid", () => {
  test("books nothing when the provider says the payment is still open", async () => {
    const payment = await createPayment(env, owner);
    const sumBefore = await ledgerSum(env);

    const eventId = await forgeInboxRow(
      "checkout.session.completed",
      sessionObject(payment, "complete", "paid"),
    );
    await env.runInbox();
    const full = await paymentDetail(env, owner, payment.id);

    expect(full.status).toBe("open");
    expect(full.ledger_entries).toEqual([]);
    expect(await ledgerSum(env)).toBe(sumBefore);
    expect(await inboxRecord(env, eventId)).toMatchObject({
      status: "ignored",
      outcome: "not_confirmed_by_provider",
    });
  });

  test("an id of a session we never created finds no payment, however well the rest fits", async () => {
    const payment = await createPayment(env, owner);

    const eventId = await forgeInboxRow("checkout.session.completed", {
      ...sessionObject(payment, "complete", "paid"),
      id: "cs_test_forgedbyanattacker0000",
    });
    await env.runInbox();

    expect(await inboxRecord(env, eventId)).toMatchObject({ outcome: "no_matching_payment" });
    expect((await paymentDetail(env, owner, payment.id)).status).toBe("open");
  });

  test("a payment that really was paid is still booked, once", async () => {
    const payment = await createPaidPayment(env, owner);

    const full = await paymentDetail(env, owner, payment.id);

    expect(full.status).toBe("paid");
    expect(full.ledger_entries).toHaveLength(2);
    expect(await ledgerSum(env)).toBe(0);
  });

  test("a genuine event waits, and is not lost, while the provider cannot be asked", async () => {
    const payment = await createPayment(env, owner);
    await env.simulator.setStatus(payment.provider_payment_id, "paid");
    await env.simulator.failNextRequests(1);

    const first = await env.runInbox();
    expect((await paymentDetail(env, owner, payment.id)).status).toBe("open");
    await env.admin.query(
      "UPDATE webhook_inbox SET next_attempt_at = now() WHERE status = 'received'",
    );
    const second = await env.runInbox();

    expect(first).toMatchObject({ processed: 0, retried: 1 });
    expect(second).toMatchObject({ processed: 1, retried: 0 });
    expect((await paymentDetail(env, owner, payment.id)).status).toBe("paid");
  });
});

/** A refund row the API never finished: it has no provider id yet. */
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

function refundObject(
  id: string,
  status: string,
  amount: number,
  ours: { refundId: string; paymentId: string },
): Record<string, unknown> {
  return {
    id,
    object: "refund",
    status,
    amount,
    currency: "eur",
    metadata: { refund_id: ours.refundId, payment_id: ours.paymentId },
  };
}

describe("a forged event that says a payment expired", () => {
  test("leaves an open payment open, so a customer who then pays is still booked", async () => {
    const payment = await createPayment(env, owner);

    const eventId = await forgeInboxRow(
      "checkout.session.expired",
      sessionObject(payment, "expired", "unpaid"),
    );
    await env.runInbox();

    expect((await paymentDetail(env, owner, payment.id)).status).toBe("open");
    expect(await inboxRecord(env, eventId)).toMatchObject({
      status: "ignored",
      outcome: "not_confirmed_by_provider",
    });
    await env.simulator.setStatus(payment.provider_payment_id, "paid");
    await env.runInbox();
    expect((await paymentDetail(env, owner, payment.id)).status).toBe("paid");
  });
});

describe("a forged event that says a settle-later payment failed (H8)", () => {
  test("does not close a payment the provider has meanwhile been paid for", async () => {
    const payment = await createPayment(env, owner);
    await env.simulator.setStatus(payment.provider_payment_id, "pending");
    await env.runInbox();
    // The money arrives at the provider; its notification is still on the way.
    await env.simulator.setDelivery({ mode: "held" });
    await env.simulator.setStatus(payment.provider_payment_id, "paid");

    const eventId = await forgeInboxRow(
      "checkout.session.async_payment_failed",
      sessionObject(payment, "complete", "unpaid"),
    );
    await env.runInbox();

    expect((await paymentDetail(env, owner, payment.id)).status).toBe("pending");
    expect(await inboxRecord(env, eventId)).toMatchObject({
      status: "ignored",
      outcome: "not_confirmed_by_provider",
    });
    await env.simulator.flush();
    await env.runInbox();
    expect((await paymentDetail(env, owner, payment.id)).status).toBe("paid");
  });
});

describe("a forged event that says a refund failed", () => {
  test("does not close a refund that is still going through, so its money is booked later", async () => {
    const payment = await createPaidPayment(env, owner);
    await env.simulator.setNextRefundStatus("pending");
    const refund = (await requestRefund(env, owner, payment.id, { amount_minor: 300 })).json().data;

    const eventId = await forgeInboxRow(
      "refund.failed",
      refundObject(refund.provider_refund_id, "failed", 300, {
        refundId: refund.id,
        paymentId: payment.id,
      }),
    );
    await env.runInbox();
    const stillPending = await paymentDetail(env, owner, payment.id);
    await env.simulator.setRefundStatus(refund.provider_refund_id, "succeeded");
    await env.runInbox();
    const settled = await paymentDetail(env, owner, payment.id);

    expect(stillPending.refunds).toMatchObject([{ id: refund.id, status: "pending" }]);
    expect(await inboxRecord(env, eventId)).toMatchObject({ outcome: "not_confirmed_by_provider" });
    expect(settled.refunds).toMatchObject([{ id: refund.id, status: "succeeded" }]);
    expect(settled.refunded_minor).toBe(300);
    expect(await ledgerSum(env)).toBe(0);
  });
});

describe("a forged event that borrows another refund's id", () => {
  test("does not book our unfinished refund with a real refund of the same amount", async () => {
    // A refund that exists at the provider but is none of ours: made in its dashboard, say.
    const first = await createPaidPayment(env, owner);
    await env.simulator.setDelivery({ mode: "dropped" });
    const foreign = await env.provider.createRefund({
      idempotencyKey: `foreign:${randomUUID()}`,
      providerPaymentId: first.provider_payment_id,
      amountMinor: 400,
      reason: undefined,
      refundId: randomUUID(),
      paymentId: first.id,
    });
    await env.simulator.setDelivery({ mode: "immediate" });
    const second = await createPaidPayment(env, owner);
    const ours = await insertUnfinishedRefund(second.id, 400);
    const balanceBefore = await merchantBalance(env, merchant.id);

    const eventId = await forgeInboxRow(
      "refund.updated",
      refundObject(foreign.id, "succeeded", 400, { refundId: ours, paymentId: second.id }),
    );
    await env.runInbox();
    const row = await env.admin.query(
      "SELECT status, provider_refund_id FROM refunds WHERE id = $1",
      [ours],
    );

    expect(row.rows[0]).toMatchObject({ status: "created", provider_refund_id: null });
    expect(await merchantBalance(env, merchant.id)).toBe(balanceBefore);
    expect(await inboxRecord(env, eventId)).toMatchObject({ outcome: "not_confirmed_by_provider" });
  });

  test("does not adopt an id the provider has never heard of", async () => {
    const payment = await createPaidPayment(env, owner);
    const ours = await insertUnfinishedRefund(payment.id, 250);

    const eventId = await forgeInboxRow(
      "refund.created",
      refundObject("re_forgedbyanattacker00", "pending", 250, {
        refundId: ours,
        paymentId: payment.id,
      }),
    );
    await env.runInbox();
    const row = await env.admin.query("SELECT provider_refund_id FROM refunds WHERE id = $1", [
      ours,
    ]);

    expect(row.rows[0]).toMatchObject({ provider_refund_id: null });
    expect(await inboxRecord(env, eventId)).toMatchObject({ outcome: "not_confirmed_by_provider" });
  });
});

describe("a forged event that says a refund succeeded", () => {
  test("books nothing when the provider says the refund is still pending", async () => {
    const payment = await createPaidPayment(env, owner);
    await env.simulator.setNextRefundStatus("pending");
    const refund = (await requestRefund(env, owner, payment.id, { amount_minor: 300 })).json().data;
    const balanceBefore = await merchantBalance(env, merchant.id);

    const eventId = await forgeInboxRow("refund.updated", {
      id: refund.provider_refund_id,
      object: "refund",
      status: "succeeded",
      amount: 300,
      currency: "eur",
      metadata: { refund_id: refund.id, payment_id: payment.id },
    });
    await env.runInbox();
    const full = await paymentDetail(env, owner, payment.id);

    expect(full.refunds).toMatchObject([{ id: refund.id, status: "pending" }]);
    expect(await merchantBalance(env, merchant.id)).toBe(balanceBefore);
    expect(await ledgerSum(env)).toBe(0);
    expect(await inboxRecord(env, eventId)).toMatchObject({
      status: "ignored",
      outcome: "not_confirmed_by_provider",
    });
  });

  test("a refund the provider holds for another amount is retried, never booked", async () => {
    const payment = await createPaidPayment(env, owner);
    const refund = (await requestRefund(env, owner, payment.id, { amount_minor: 300 })).json().data;
    // The provider's own notifications of this refund are handled first.
    await env.runInbox();
    const ledgerBefore = await ledgerSum(env);

    const eventId = await forgeInboxRow(
      "refund.updated",
      refundObject(refund.provider_refund_id, "succeeded", 301, {
        refundId: refund.id,
        paymentId: payment.id,
      }),
    );
    const summary = await env.runInbox();

    expect(summary).toMatchObject({ processed: 0, retried: 1 });
    expect(await inboxRecord(env, eventId)).toMatchObject({
      status: "received",
      last_error: "Provider data does not match",
    });
    expect(await ledgerSum(env)).toBe(ledgerBefore);
  });

  test("a refund the provider did complete is still booked", async () => {
    const payment = await createPaidPayment(env, owner);
    await env.simulator.setNextRefundStatus("pending");
    const refund = (await requestRefund(env, owner, payment.id, { amount_minor: 300 })).json().data;

    await env.simulator.setRefundStatus(refund.provider_refund_id, "succeeded");
    await env.runInbox();
    const full = await paymentDetail(env, owner, payment.id);

    expect(full.refunds).toMatchObject([{ id: refund.id, status: "succeeded" }]);
    expect(await ledgerSum(env)).toBe(0);
  });
});
