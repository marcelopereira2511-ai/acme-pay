import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import {
  createEventsEnvironment,
  type EventsEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";
import {
  createPaidPayment,
  createPayment,
  inboxRecord,
  merchantBalance,
  payAtProvider,
  postEvent,
} from "./flows.ts";

// B6 (ADR 0044): the provider's disputes reach the ledger through the inbox. The event only names
// the dispute; what it says is what the provider says now (as for captures, ADR 0018), and each
// step is booked once, whatever the order and the number of times it is told.

let env: EventsEnvironment;

beforeAll(async () => {
  env = await createEventsEnvironment();
});
afterAll(async () => {
  await env.close();
});
beforeEach(async () => {
  await env.simulator.setDelivery({ mode: "immediate" });
});

interface Shop {
  readonly merchant: TestMerchant;
  readonly developer: TestUser;
}

async function createShop(): Promise<Shop> {
  const merchant = await env.createMerchant();
  const developer = await env.createUser();
  await env.addMember(merchant, developer, "developer");
  return { merchant, developer };
}

async function paidShop(amount = 1000) {
  const shop = await createShop();
  const payment = await createPaidPayment(env, shop.developer, amount);
  return { ...shop, payment };
}

async function disputeRow(providerDisputeId: string) {
  const result = await env.admin.query<{
    status: string;
    amount_minor: number;
    merchant_id: string;
    payment_id: string;
    reason: string;
    evidence_due_by: Date | null;
  }>(
    `SELECT status, amount_minor, merchant_id, payment_id, reason, evidence_due_by
     FROM disputes WHERE provider_dispute_id = $1`,
    [providerDisputeId],
  );
  return result.rows[0];
}

async function bookedKinds(providerDisputeId: string): Promise<string[]> {
  const result = await env.admin.query<{ kind: string }>(
    `SELECT ledger_transactions.kind FROM ledger_transactions
     JOIN disputes ON disputes.id = ledger_transactions.dispute_id
     WHERE disputes.provider_dispute_id = $1 ORDER BY ledger_transactions.created_at, kind`,
    [providerDisputeId],
  );
  return result.rows.map((row) => row.kind).sort();
}

async function lastEventOf(providerDisputeId: string) {
  const result = await env.admin.query<{
    status: string;
    outcome: string;
    last_error: string | null;
  }>(
    `SELECT status, outcome, last_error FROM webhook_inbox
     WHERE payload -> 'object' ->> 'id' = $1 ORDER BY id DESC LIMIT 1`,
    [providerDisputeId],
  );
  return result.rows[0];
}

describe("a dispute event", () => {
  test("opens the dispute and takes its funds out of the merchant's balance", async () => {
    const shop = await paidShop(1000);

    const disputeId = await env.simulator.openDispute(shop.payment.provider_payment_id, {
      amount: 400,
    });
    const summary = await env.runInbox();

    expect(summary.processed).toBeGreaterThanOrEqual(1);
    expect(await disputeRow(disputeId)).toMatchObject({
      status: "needs_response",
      amount_minor: 400,
      merchant_id: shop.merchant.id,
      payment_id: shop.payment.id,
      reason: "fraudulent",
    });
    expect((await disputeRow(disputeId))?.evidence_due_by).toBeInstanceOf(Date);
    expect(await bookedKinds(disputeId)).toEqual(["dispute_withdrawn"]);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(600);
  });

  test("a warning is kept and moves no money, and booking waits until it becomes a dispute", async () => {
    const shop = await paidShop(1000);
    const disputeId = await env.simulator.openDispute(shop.payment.provider_payment_id, {
      status: "warning_needs_response",
    });
    await env.runInbox();
    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);
    expect(await bookedKinds(disputeId)).toEqual([]);
    // Kept, and handled: not an event that failed and was rolled back.
    expect((await disputeRow(disputeId))?.status).toBe("warning_needs_response");
    expect(await lastEventOf(disputeId)).toMatchObject({ status: "processed", outcome: "applied" });

    await env.simulator.setDisputeStatus(disputeId, "needs_response");
    await env.runInbox();

    expect((await disputeRow(disputeId))?.status).toBe("needs_response");
    expect(await merchantBalance(env, shop.merchant.id)).toBe(0);
  });

  test("winning gives the funds back, once", async () => {
    const shop = await paidShop(1000);
    const disputeId = await env.simulator.openDispute(shop.payment.provider_payment_id);
    await env.runInbox();

    await env.simulator.setDisputeStatus(disputeId, "won");
    await env.runInbox();
    await env.simulator.setDisputeStatus(disputeId, "won");
    await env.runInbox();

    expect((await disputeRow(disputeId))?.status).toBe("won");
    expect(await bookedKinds(disputeId)).toEqual(["dispute_reinstated", "dispute_withdrawn"]);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);
  });

  test("losing keeps the funds taken", async () => {
    const shop = await paidShop(1000);
    const disputeId = await env.simulator.openDispute(shop.payment.provider_payment_id);
    await env.runInbox();

    await env.simulator.setDisputeStatus(disputeId, "under_review");
    await env.simulator.setDisputeStatus(disputeId, "lost");
    await env.runInbox();

    expect((await disputeRow(disputeId))?.status).toBe("lost");
    expect(await bookedKinds(disputeId)).toEqual(["dispute_withdrawn"]);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(0);
  });

  test("a dispute that ends because the charge was refunded gives the funds back as winning does", async () => {
    const shop = await paidShop(1000);
    const disputeId = await env.simulator.openDispute(shop.payment.provider_payment_id);
    await env.runInbox();

    await env.simulator.setDisputeStatus(disputeId, "charge_refunded");
    await env.runInbox();

    expect(await bookedKinds(disputeId)).toEqual(["dispute_reinstated", "dispute_withdrawn"]);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);
  });

  test("told late, out of order and twice, it lands in the same place", async () => {
    const shop = await paidShop(1000);
    await env.simulator.setDelivery({ mode: "held", duplicates: 1 });
    const disputeId = await env.simulator.openDispute(shop.payment.provider_payment_id);
    await env.simulator.setDisputeStatus(disputeId, "under_review");
    await env.simulator.setDisputeStatus(disputeId, "won");
    await env.simulator.flush("reversed");

    await env.runInbox();

    expect((await disputeRow(disputeId))?.status).toBe("won");
    expect(await bookedKinds(disputeId)).toEqual(["dispute_reinstated", "dispute_withdrawn"]);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);
  });

  test("a provider that reports an earlier stage than ours changes nothing", async () => {
    const shop = await paidShop(1000);
    const disputeId = await env.simulator.openDispute(shop.payment.provider_payment_id);
    await env.simulator.setDisputeStatus(disputeId, "lost");
    await env.runInbox();

    await env.simulator.setDisputeStatus(disputeId, "needs_response");
    await env.runInbox();

    expect((await disputeRow(disputeId))?.status).toBe("lost");
    expect(await lastEventOf(disputeId)).toMatchObject({
      status: "processed",
      outcome: "no_change",
    });
    expect(await merchantBalance(env, shop.merchant.id)).toBe(0);
  });

  test("a dispute whose amount is not the one we hold is not booked, and the event stays visible as failing", async () => {
    const shop = await paidShop(1000);
    const disputeId = await env.simulator.openDispute(shop.payment.provider_payment_id, {
      amount: 400,
    });
    await env.runInbox();
    await env.admin.query("UPDATE disputes SET amount_minor = 300 WHERE provider_dispute_id = $1", [
      disputeId,
    ]);

    await env.simulator.setDisputeStatus(disputeId, "won");
    await env.runInbox();

    expect((await disputeRow(disputeId))?.status).toBe("needs_response");
    expect(await lastEventOf(disputeId)).toMatchObject({ status: "received" });
    expect((await lastEventOf(disputeId))?.last_error).toMatch(/does not match/);
  });

  test("a dispute first heard of when it is already won is withdrawn and reinstated at once", async () => {
    const shop = await paidShop(1000);
    const disputeId = await env.simulator.openDispute(shop.payment.provider_payment_id, {
      status: "won",
    });

    await env.runInbox();

    expect(await bookedKinds(disputeId)).toEqual(["dispute_reinstated", "dispute_withdrawn"]);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);
  });
});

describe("a dispute event that the provider does not back up", () => {
  test("a forged one, for a dispute the provider does not know, books nothing", async () => {
    const shop = await paidShop(1000);
    const { eventId } = await postEvent(env, "charge.dispute.created", {
      id: "dp_forged0000000000000000",
      object: "dispute",
      status: "lost",
      amount: 1000,
      currency: "eur",
      reason: "fraudulent",
      payment_intent: "pi_handmade",
    });

    await env.runInbox();

    expect(await inboxRecord(env, eventId)).toMatchObject({
      status: "ignored",
      outcome: "not_confirmed_by_provider",
    });
    expect(await disputeRow("dp_forged0000000000000000")).toBeUndefined();
    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);
  });

  test("a real dispute named with a lying status is booked as the provider says, not as the event says", async () => {
    const shop = await paidShop(1000);
    await env.simulator.setDelivery({ mode: "dropped" });
    const disputeId = await env.simulator.openDispute(shop.payment.provider_payment_id);
    await env.simulator.setDelivery({ mode: "immediate" });
    await postEvent(env, "charge.dispute.closed", {
      id: disputeId,
      object: "dispute",
      status: "won",
      amount: 1000,
      currency: "eur",
      reason: "fraudulent",
      payment_intent: "pi_handmade",
    });

    await env.runInbox();

    expect((await disputeRow(disputeId))?.status).toBe("needs_response");
    expect(await merchantBalance(env, shop.merchant.id)).toBe(0);
  });

  test("a dispute for a payment that is not paid here is not booked, and the event is kept to be tried again", async () => {
    const shop = await createShop();
    const payment = await createPayment(env, shop.developer, 1000);
    // Paid at the provider, whose news was lost: here the payment is still open.
    await payAtProvider(env, payment);
    const disputeId = await env.simulator.openDispute(payment.provider_payment_id);

    await env.runInbox();

    expect(await disputeRow(disputeId)).toBeUndefined();
    expect(await merchantBalance(env, shop.merchant.id)).toBe(0);
    const record = await env.admin.query<{
      status: string;
      attempts: number;
      last_error: string;
      merchant_id: string;
    }>(
      `SELECT status, attempts, last_error, merchant_id FROM webhook_inbox
       WHERE event_type = 'charge.dispute.created' AND payment_id = $1`,
      [payment.id],
    );
    expect(record.rows[0]).toMatchObject({ status: "received", attempts: 1 });
    expect(record.rows[0]?.last_error).toMatch(/paid/);
    // Attributed to the merchant, so that it can be seen if it ends as failed (ADR 0039).
    expect(record.rows[0]?.merchant_id).toBe(shop.merchant.id);
  });

  test("a dispute event in a shape we cannot read fails where it can be seen, and books nothing", async () => {
    const shop = await paidShop(1000);
    const { eventId } = await postEvent(env, "charge.dispute.created", {
      id: "dp_unreadable00000000000000",
      object: "dispute",
      status: "a_status_added_later",
      amount: 1000,
      currency: "eur",
      reason: "fraudulent",
      payment_intent: "pi_handmade",
    });

    await env.runInbox();

    expect(await inboxRecord(env, eventId)).toMatchObject({ status: "received", attempts: 1 });
    expect((await inboxRecord(env, eventId))?.last_error).toMatch(/does not read/);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);
  });

  test("one for a payment that is not ours is ignored", async () => {
    const strange = await env.provider.createPayment({
      idempotencyKey: "dispute-test-strange",
      amountMinor: 700,
      currency: "EUR",
      description: "Not ours",
      redirectUrl: "https://example.test/done",
      paymentId: "00000000-0000-4000-8000-000000000000",
    });
    await env.simulator.setStatus(strange.id, "paid");
    const disputeId = await env.simulator.openDispute(strange.id);

    await env.runInbox();

    expect(await disputeRow(disputeId)).toBeUndefined();
    const record = await env.admin.query<{ status: string; outcome: string }>(
      `SELECT status, outcome FROM webhook_inbox
       WHERE event_type = 'charge.dispute.created' AND payload -> 'object' ->> 'id' = $1`,
      [disputeId],
    );
    expect(record.rows[0]).toMatchObject({ status: "ignored", outcome: "no_matching_payment" });
  });
});
