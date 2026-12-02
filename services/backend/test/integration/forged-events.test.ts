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

  test("books nothing when the session id is made up, however well the rest fits", async () => {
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
