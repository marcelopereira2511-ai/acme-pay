import { randomUUID } from "node:crypto";
import type { LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { setMerchantScope, withTransaction } from "../../src/db/tenant.ts";
import {
  createEventsEnvironment,
  type EventsEnvironment,
  INBOX_MAX_ATTEMPTS,
  TASK_TOKEN,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";
import {
  count,
  createPayment,
  inboxRecord,
  ledgerSum,
  payAtProvider,
  paymentDetail,
  postEvent,
  sessionObject,
} from "./flows.ts";

let env: EventsEnvironment;
let merchant: TestMerchant;
let otherMerchant: TestMerchant;
let developer: TestUser;
let analyst: TestUser;
let outsider: TestUser;

const SIX_MINUTES_MS = 360_000;

async function statusHistory(paymentId: string): Promise<string[]> {
  const full = await paymentDetail(env, developer, paymentId);
  return full.events.map(
    (event: { to_status: string; source: string }) => `${event.to_status}:${event.source}`,
  );
}

beforeAll(async () => {
  env = await createEventsEnvironment();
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

beforeEach(async () => {
  await env.simulator.setDelivery({ mode: "immediate" });
  // Whatever an earlier test left queued is handled before the next one counts.
  await env.runInbox();
});

describe("a notification is only accepted when the provider signed it", () => {
  test("a correctly signed event is stored and acknowledged", async () => {
    const payment = await createPayment(env, developer);

    const { response, eventId } = await postEvent(
      env,
      "checkout.session.completed",
      sessionObject(payment, "complete", "paid"),
    );

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ received: true, duplicate: false });
    expect(await inboxRecord(env, eventId)).toMatchObject({ status: "received", attempts: 0 });
  });

  test.each([
    ["signed with another secret", { secret: "whsec_not_the_real_secret" }],
    ["signed six minutes ago", { signedAt: new Date(Date.now() - SIX_MINUTES_MS) }],
  ])("an event %s is refused and not stored", async (_case, options) => {
    const payment = await createPayment(env, developer);

    const { response, eventId } = await postEvent(
      env,
      "checkout.session.completed",
      sessionObject(payment, "complete", "paid"),
      options,
    );

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("invalid_signature");
    expect(await inboxRecord(env, eventId)).toBeUndefined();
  });

  test("a body changed after it was signed is refused", async () => {
    const payment = await createPayment(env, developer);
    const before = await count(env, "SELECT count(*)::int AS count FROM webhook_inbox");
    const signedFor = await postEvent(
      env,
      "checkout.session.expired",
      sessionObject(payment, "expired", "unpaid"),
      { id: "evt_original" },
    );
    const { signature } = signedFor;

    const forged = await env.webhooks.inject({
      method: "POST",
      url: "/webhooks/stripe",
      headers: { "content-type": "application/json", "stripe-signature": signature },
      payload: JSON.stringify({
        id: "evt_forged",
        object: "event",
        type: "checkout.session.completed",
        created: Math.floor(Date.now() / 1000),
        livemode: false,
        data: { object: sessionObject(payment, "complete", "paid") },
      }),
    });

    expect(forged.statusCode).toBe(400);
    expect(await inboxRecord(env, "evt_forged")).toBeUndefined();
    // Only the genuine one was stored.
    expect(await count(env, "SELECT count(*)::int AS count FROM webhook_inbox")).toBe(before + 1);
  });

  test("a request with no signature at all is refused", async () => {
    const response = await env.webhooks.inject({
      method: "POST",
      url: "/webhooks/stripe",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ id: "evt_unsigned", object: "event" }),
    });

    expect(response.statusCode).toBe(400);
    expect(await inboxRecord(env, "evt_unsigned")).toBeUndefined();
  });

  test("a genuine event from live mode is refused", async () => {
    const payment = await createPayment(env, developer);

    const { response, eventId } = await postEvent(
      env,
      "checkout.session.completed",
      sessionObject(payment, "complete", "paid"),
      { livemode: true },
    );

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("live_mode_refused");
    expect(await inboxRecord(env, eventId)).toBeUndefined();
  });

  test("the customer's personal details are not kept", async () => {
    const payment = await createPayment(env, developer);

    const { eventId } = await postEvent(
      env,
      "checkout.session.completed",
      sessionObject(payment, "complete", "paid"),
    );
    const stored = await inboxRecord(env, eventId);

    expect(JSON.stringify(stored?.payload)).not.toContain("customer@example.com");
    expect(stored?.payload.object).toMatchObject({
      id: payment.provider_payment_id,
      status: "complete",
      payment_status: "paid",
      amount_total: 1050,
    });
    expect(Object.keys(stored?.payload.object)).not.toContain("customer_details");
  });
});

describe("a payment paid at the provider", () => {
  test("becomes paid here through the notification alone, and is booked", async () => {
    const payment = await createPayment(env, developer);

    await env.simulator.setStatus(payment.provider_payment_id, "paid");
    const summary = await env.runInbox();
    const full = await paymentDetail(env, developer, payment.id);

    expect(summary).toEqual({ processed: 1, ignored: 0, retried: 0, failed: 0 });
    expect(full.status).toBe("paid");
    expect(await statusHistory(payment.id)).toEqual(["created:api", "open:api", "paid:webhook"]);
    expect(full.ledger_entries).toMatchObject([
      { account: "provider_receivable", direction: "debit", amount_minor: 1050 },
      { account: "merchant_balance", direction: "credit", amount_minor: 1050 },
    ]);
    expect(await ledgerSum(env)).toBe(0);
  });

  test("the inbox row ends up attached to the payment and its merchant", async () => {
    const payment = await createPayment(env, developer);
    await payAtProvider(env, payment);
    const { eventId } = await postEvent(
      env,
      "checkout.session.completed",
      sessionObject(payment, "complete", "paid"),
    );

    await env.runInbox();

    expect(await inboxRecord(env, eventId)).toMatchObject({
      status: "processed",
      outcome: "applied",
      attempts: 1,
      merchant_id: merchant.id,
      payment_id: payment.id,
    });
  });
});

describe("the same notification delivered more than once", () => {
  test("is stored once, counted, and changes the payment once", async () => {
    const payment = await createPayment(env, developer);
    await env.simulator.setDelivery({ mode: "immediate", duplicates: 4 });

    await env.simulator.setStatus(payment.provider_payment_id, "paid");
    const summary = await env.runInbox();

    expect(summary.processed).toBe(1);
    expect(
      await count(env, "SELECT count(*)::int AS count FROM webhook_inbox WHERE payment_id = $1", [
        payment.id,
      ]),
    ).toBe(1);
    expect(
      await count(env, "SELECT duplicate_count AS count FROM webhook_inbox WHERE payment_id = $1", [
        payment.id,
      ]),
    ).toBe(4);
    expect(
      await count(
        env,
        "SELECT count(*)::int AS count FROM ledger_transactions WHERE payment_id = $1",
        [payment.id],
      ),
    ).toBe(1);
  });

  test("a duplicate that arrives after the event was handled is not handled again", async () => {
    const payment = await createPayment(env, developer);
    await payAtProvider(env, payment);
    const object = sessionObject(payment, "complete", "paid");
    const first = await postEvent(env, "checkout.session.completed", object);
    await env.runInbox();

    const again = await postEvent(env, "checkout.session.completed", object, {
      id: first.eventId,
    });
    const summary = await env.runInbox();

    expect(again.response.json()).toEqual({ received: true, duplicate: true });
    expect(summary).toEqual({ processed: 0, ignored: 0, retried: 0, failed: 0 });
    expect(await inboxRecord(env, first.eventId)).toMatchObject({
      status: "processed",
      attempts: 1,
      duplicate_count: 1,
    });
  });

  test("ten workers running at once handle one event once", async () => {
    const payment = await createPayment(env, developer);
    await payAtProvider(env, payment);
    await postEvent(env, "checkout.session.completed", sessionObject(payment, "complete", "paid"));

    const summaries = await Promise.all(Array.from({ length: 10 }, () => env.runInbox()));

    expect(summaries.reduce((total, summary) => total + summary.processed, 0)).toBe(1);
    expect(await statusHistory(payment.id)).toEqual(["created:api", "open:api", "paid:webhook"]);
    expect(await ledgerSum(env)).toBe(0);
  });
});

describe("notifications that arrive out of order", () => {
  test("'paid' before 'pending': the payment ends paid and is booked once", async () => {
    const payment = await createPayment(env, developer);
    await env.simulator.setDelivery({ mode: "held" });
    await env.simulator.setStatus(payment.provider_payment_id, "pending");
    await env.simulator.setStatus(payment.provider_payment_id, "paid");

    const deliveries = await env.simulator.flush("reversed");
    const summary = await env.runInbox();

    expect(deliveries.map((delivery) => delivery.event_type)).toEqual([
      "checkout.session.async_payment_succeeded",
      "checkout.session.completed",
    ]);
    expect(summary.processed).toBe(2);
    // The late 'pending' is old news: it is acknowledged and changes nothing.
    expect(await statusHistory(payment.id)).toEqual(["created:api", "open:api", "paid:webhook"]);
    expect(
      await count(
        env,
        "SELECT count(*)::int AS count FROM webhook_inbox WHERE payment_id = $1 AND outcome = 'no_change'",
        [payment.id],
      ),
    ).toBe(1);
    expect(await ledgerSum(env)).toBe(0);
  });

  test("held back and delivered late, in order: the same result", async () => {
    const payment = await createPayment(env, developer);
    await env.simulator.setDelivery({ mode: "held" });
    await env.simulator.setStatus(payment.provider_payment_id, "pending");
    await env.simulator.setStatus(payment.provider_payment_id, "paid");
    const beforeDelivery = (await paymentDetail(env, developer, payment.id)).status;

    await env.simulator.flush("sent");
    await env.runInbox();

    expect(beforeDelivery).toBe("open");
    expect(await statusHistory(payment.id)).toEqual([
      "created:api",
      "open:api",
      "pending:webhook",
      "paid:webhook",
    ]);
  });
});

describe("a payment that was waiting for its money and does not get it", () => {
  test("is marked failed by the notification, which asking the provider can never do", async () => {
    const payment = await createPayment(env, developer);
    await env.simulator.setStatus(payment.provider_payment_id, "pending");
    await env.runInbox();

    // Asking the provider still says "pending": the session does not change.
    const polled = await env.app.inject({
      method: "POST",
      url: `/v1/payments/${payment.id}/refresh`,
      headers: await developer.headers(),
    });
    await env.simulator.failAsyncPayment(payment.provider_payment_id);
    await env.runInbox();
    const full = await paymentDetail(env, developer, payment.id);

    expect(polled.json().data.status).toBe("pending");
    expect(full.status).toBe("failed");
    expect(full.ledger_entries).toEqual([]);
  });

  test("even when the failure overtakes the notification that said 'pending'", async () => {
    const payment = await createPayment(env, developer);
    await env.simulator.setDelivery({ mode: "held" });
    await env.simulator.setStatus(payment.provider_payment_id, "pending");
    await env.simulator.failAsyncPayment(payment.provider_payment_id);

    await env.simulator.flush("reversed");
    await env.runInbox();

    expect(await statusHistory(payment.id)).toEqual([
      "created:api",
      "open:api",
      "pending:webhook",
      "failed:webhook",
    ]);
  });

  test("an async-failure event whose session is not a settle-later payment changes nothing", async () => {
    // A failure event must carry a complete-and-unpaid session. One that reads
    // as paid is malformed; it must be rejected before it writes anything, not
    // applied as a paid status with the wrong label.
    const payment = await createPayment(env, developer);

    const { eventId } = await postEvent(
      env,
      "checkout.session.async_payment_failed",
      sessionObject(payment, "complete", "paid"),
    );
    const summary = await env.runInbox();
    const full = await paymentDetail(env, developer, payment.id);

    expect(summary).toEqual({ processed: 0, ignored: 1, retried: 0, failed: 0 });
    expect(await inboxRecord(env, eventId)).toMatchObject({
      status: "ignored",
      outcome: "inconsistent_event",
      payment_id: payment.id,
    });
    expect(full.status).toBe("open");
    expect(full.ledger_entries).toEqual([]);
  });
});

describe("events there is nothing to do for", () => {
  test("an event type this system does not act on is ignored", async () => {
    const { eventId } = await postEvent(env, "customer.created", {
      id: "cus_1",
      object: "customer",
    });

    const summary = await env.runInbox();

    expect(summary).toEqual({ processed: 0, ignored: 1, retried: 0, failed: 0 });
    expect(await inboxRecord(env, eventId)).toMatchObject({
      status: "ignored",
      outcome: "unhandled_type",
      merchant_id: null,
    });
  });

  test("a session that is not one of ours is ignored", async () => {
    const stranger = {
      id: randomUUID(),
      provider_payment_id: "cs_test_someoneelse",
      amount_minor: 500,
    };

    const { eventId } = await postEvent(
      env,
      "checkout.session.completed",
      sessionObject(stranger, "complete", "paid"),
    );
    await env.runInbox();

    expect(await inboxRecord(env, eventId)).toMatchObject({
      status: "ignored",
      outcome: "no_matching_payment",
    });
  });
});

describe("an event that cannot be handled", () => {
  test("is retried, then set aside, and never blocks the events behind it", async () => {
    const poisoned = await createPayment(env, developer);
    const healthy = await createPayment(env, developer);
    await payAtProvider(env, poisoned);
    await payAtProvider(env, healthy);
    // Signed by the provider, but for another amount than the one the provider holds
    // for the payment: the worker's confirmation refuses it.
    const bad = await postEvent(
      env,
      "checkout.session.completed",
      sessionObject({ ...poisoned, amount_minor: 999_999 }, "complete", "paid"),
    );
    await postEvent(env, "checkout.session.completed", sessionObject(healthy, "complete", "paid"));

    const runs = [];
    for (let run = 0; run < INBOX_MAX_ATTEMPTS; run += 1) {
      runs.push(await env.runInbox());
    }

    expect(runs[0]).toEqual({ processed: 1, ignored: 0, retried: 1, failed: 0 });
    expect(runs.at(-1)).toEqual({ processed: 0, ignored: 0, retried: 0, failed: 1 });
    expect(await inboxRecord(env, bad.eventId)).toMatchObject({
      status: "failed",
      attempts: INBOX_MAX_ATTEMPTS,
      last_error: "Provider data does not match",
    });
    expect((await paymentDetail(env, developer, poisoned.id)).status).toBe("open");
    expect((await paymentDetail(env, developer, healthy.id)).status).toBe("paid");
    // Set aside for good: it is not picked up again.
    expect(await env.runInbox()).toEqual({ processed: 0, ignored: 0, retried: 0, failed: 0 });
  });

  test("a commit-time ledger check is surfaced inside the handling block, where it can be counted", async () => {
    // The worker runs SET CONSTRAINTS ALL IMMEDIATE inside its savepoint so a
    // deferred check becomes a normal, counted attempt instead of rolling the
    // whole run back at COMMIT. This proves the mechanism it relies on: a
    // payment moved to paid without its ledger entry fails at that statement,
    // not later, so the inbox's catch would record it.
    const payment = await createPayment(env, developer);

    const atStatement = withTransaction(env.systemPool, async (client) => {
      await setMerchantScope(client, merchant.id);
      // open -> paid is a legal transition; the ledger posting is skipped.
      await client.query(
        "UPDATE payments SET status = 'paid', version = version + 1 WHERE id = $1",
        [payment.id],
      );
      // Without this line the violation would wait for COMMIT, outside any try.
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    });

    await expect(atStatement).rejects.toThrow(/paid but has no ledger transaction/);
    expect((await paymentDetail(env, developer, payment.id)).status).toBe("open");
  });

  test("an event for a payment not linked to its session yet waits instead of being dropped", async () => {
    // The provider is down: the payment exists here without a session id.
    await env.simulator.failNextRequests(1);
    const key = randomUUID();
    const request = async () =>
      env.app.inject({
        method: "POST",
        url: "/v1/payments",
        headers: { ...(await developer.headers()), "idempotency-key": key },
        payload: { amount_minor: 700, currency: "EUR", description: "Order 7" },
      });
    await request();
    const local = await env.admin.query<{ id: string }>(
      "SELECT resource_id AS id FROM idempotency_keys WHERE merchant_id = $1 AND key = $2",
      [merchant.id, key],
    );
    const paymentId = local.rows[0]?.id ?? "";

    const { eventId } = await postEvent(
      env,
      "checkout.session.expired",
      sessionObject(
        { id: paymentId, provider_payment_id: "cs_test_notlinkedyet", amount_minor: 700 },
        "expired",
        "unpaid",
      ),
    );
    const summary = await env.runInbox();

    expect(summary.retried).toBe(1);
    expect(await inboxRecord(env, eventId)).toMatchObject({ status: "received", attempts: 1 });
  });
});

describe("the worker's routes", () => {
  test.each([
    ["no token", {}],
    ["a wrong token", { authorization: "Bearer not-the-task-token-000000000000" }],
    ["the token without the Bearer scheme", { authorization: TASK_TOKEN }],
  ])("refuse a request with %s", async (_case, headers) => {
    for (const task of ["inbox", "outbox", "deliveries", "emails", "reconcile", "retention"]) {
      const response = await env.worker.inject({ method: "POST", url: `/tasks/${task}`, headers });

      expect(response.statusCode).toBe(401);
    }
  });
});

describe("who can see and touch the inbox", () => {
  test("a merchant sees its own events and no one else's, nor the unassigned ones", async () => {
    const mine = await createPayment(env, developer);
    const theirs = await createPayment(env, outsider);
    await postEvent(env, "checkout.session.completed", sessionObject(mine, "complete", "paid"));
    await postEvent(env, "checkout.session.completed", sessionObject(theirs, "complete", "paid"));
    await env.runInbox();
    await postEvent(env, "customer.created", { id: "cus_2", object: "customer" });

    const visible = await withTransaction(env.appPool, async (client) => {
      await setMerchantScope(client, merchant.id);
      return client.query<{ merchant_id: string | null }>("SELECT merchant_id FROM webhook_inbox");
    });

    expect(visible.rows.length).toBeGreaterThan(0);
    expect(visible.rows.every((row) => row.merchant_id === merchant.id)).toBe(true);
  });

  test.each([
    [
      "insert an event",
      `INSERT INTO webhook_inbox (provider_event_id, event_type, payload, provider_created_at)
       VALUES ('evt_planted', 'checkout.session.completed', '{}', now())`,
    ],
    // Sending a failed event back is allowed since ADR 0039 (webhook-retry.test.ts); what a person
    // cannot do is rewrite how often it was tried.
    ["rewind an event's attempts", "UPDATE webhook_inbox SET attempts = 0"],
    ["read the outbox", "SELECT * FROM outbox_events"],
    ["mark the outbox published", "UPDATE outbox_events SET published_at = now()"],
  ])("the API's role cannot %s", async (_case, sql) => {
    const attempt = withTransaction(env.appPool, async (client) => {
      await setMerchantScope(client, merchant.id);
      await client.query(sql);
    });

    await expect(attempt).rejects.toThrow(/permission denied/);
  });

  test("the system role cannot change a payment without selecting its merchant", async () => {
    const payment = await createPayment(env, developer);

    const unscoped = await withTransaction(env.systemPool, (client) =>
      client.query("UPDATE payments SET status = 'expired', version = version + 1 WHERE id = $1", [
        payment.id,
      ]),
    );
    const wrongMerchant = await withTransaction(env.systemPool, async (client) => {
      await setMerchantScope(client, otherMerchant.id);
      return client.query(
        "UPDATE payments SET status = 'expired', version = version + 1 WHERE id = $1",
        [payment.id],
      );
    });

    expect(unscoped.rowCount).toBe(0);
    expect(wrongMerchant.rowCount).toBe(0);
    expect((await paymentDetail(env, developer, payment.id)).status).toBe("open");
  });

  test.each([
    ["change an amount", "UPDATE payments SET amount_minor = 1 WHERE id = $1"],
    ["delete a payment", "DELETE FROM payments WHERE id = $1"],
    ["read the team", "SELECT * FROM memberships WHERE merchant_id <> $1"],
    ["read the audit log", "SELECT * FROM audit_log WHERE merchant_id <> $1"],
  ])("the system role cannot %s", async (_case, sql) => {
    const attempt = withTransaction(env.systemPool, async (client) => {
      await setMerchantScope(client, merchant.id);
      await client.query(sql, [randomUUID()]);
    });

    await expect(attempt).rejects.toThrow(/permission denied/);
  });

  test("the internet-facing receiver's role can add to the inbox", async () => {
    // What the receiver actually does: upsert on the event id, count a repeat.
    const upsert = (eventId: string) =>
      withTransaction(env.webhookPool, (client) =>
        client.query(
          `INSERT INTO webhook_inbox (provider_event_id, event_type, payload, provider_created_at)
           VALUES ($1, 'checkout.session.completed', '{}', now())
           ON CONFLICT (provider_event_id) DO UPDATE
             SET duplicate_count = webhook_inbox.duplicate_count + 1, last_received_at = now()
           RETURNING duplicate_count`,
          [eventId],
        ),
      );
    const id = `evt_${randomUUID().replaceAll("-", "")}`;

    const first = await upsert(id);
    const second = await upsert(id);

    expect(first.rows[0]?.duplicate_count).toBe(0);
    expect(second.rows[0]?.duplicate_count).toBe(1);
  });

  test.each([
    ["read a payment", "SELECT * FROM payments"],
    ["move a payment", "UPDATE payments SET status = 'expired'"],
    ["read a refund", "SELECT * FROM refunds"],
    ["read the inbox payload", "SELECT payload FROM webhook_inbox"],
    [
      "assign an inbox row to a merchant",
      "UPDATE webhook_inbox SET merchant_id = gen_random_uuid()",
    ],
    ["read the outbox", "SELECT * FROM outbox_events"],
    ["book a ledger entry", "SELECT * FROM ledger_entries"],
  ])("the receiver's role cannot %s", async (_case, sql) => {
    const attempt = withTransaction(env.webhookPool, async (client) => {
      await client.query(sql);
    });

    await expect(attempt).rejects.toThrow(/permission denied/);
  });

  test("the API's role cannot read an inbox row's raw last_error", async () => {
    const payment = await createPayment(env, developer);
    await postEvent(env, "checkout.session.completed", sessionObject(payment, "complete", "paid"));
    await env.runInbox();

    const attempt = withTransaction(env.appPool, async (client) => {
      await setMerchantScope(client, merchant.id);
      await client.query("SELECT last_error FROM webhook_inbox");
    });

    await expect(attempt).rejects.toThrow(/permission denied/);
  });
});

describe("the webhook inbox read API", () => {
  async function inbox(user: TestUser, query = ""): Promise<LightMyRequestResponse> {
    return env.app.inject({
      method: "GET",
      url: `/v1/webhooks/inbox${query}`,
      headers: await user.headers(),
    });
  }

  test("lists a merchant's events, newest first, without the raw error text", async () => {
    const payment = await createPayment(env, developer);
    await payAtProvider(env, payment);
    await postEvent(env, "checkout.session.completed", sessionObject(payment, "complete", "paid"));
    await env.runInbox();

    const response = await inbox(developer);
    const body = response.json();
    const row = body.data.find(
      (event: { payment_id: string | null }) => event.payment_id === payment.id,
    );

    expect(response.statusCode).toBe(200);
    expect(row).toMatchObject({
      event_type: "checkout.session.completed",
      status: "processed",
      outcome: "applied",
      payment_id: payment.id,
    });
    // The raw exception text is never in the response.
    expect(Object.keys(row)).not.toContain("last_error");
    // Newest first by id.
    const ids = body.data.map((event: { id: string }) => Number(event.id));
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
  });

  test("cursor pagination returns each event once", async () => {
    // Its own merchant, so the page counts are exactly these three events.
    const fresh = await env.createMerchant();
    const member = await env.createUser();
    await env.addMember(fresh, member, "developer");
    // Three payments, each with a webhook that links to it, so all three are
    // visible to the merchant (an unlinked event stays unassigned).
    for (let i = 0; i < 3; i += 1) {
      const payment = await createPayment(env, member);
      await postEvent(
        env,
        "checkout.session.completed",
        sessionObject(payment, "complete", "paid"),
      );
    }
    await env.runInbox();

    const first = (await inbox(member, "?limit=2")).json();
    const second = (await inbox(member, `?limit=2&cursor=${first.next_cursor}`)).json();
    const seen = new Set<string>([
      ...first.data.map((e: { id: string }) => e.id),
      ...second.data.map((e: { id: string }) => e.id),
    ]);

    expect(first.data).toHaveLength(2);
    expect(first.next_cursor).not.toBeNull();
    expect(second.data).toHaveLength(1);
    expect(seen.size).toBe(3);
    expect(second.next_cursor).toBeNull();
  });

  test.each([
    ["letters", "abc"],
    ["a sign", "-1"],
    ["nothing", ""],
    ["a number past bigint", "99999999999999999999"],
  ])("a cursor of %s is a bad request, not a server error", async (_case, cursor) => {
    const answer = await inbox(developer, `?cursor=${cursor}`);

    expect(answer.statusCode).toBe(400);
  });

  test("an analyst may read the inbox; another merchant sees none of it", async () => {
    const payment = await createPayment(env, developer);
    await postEvent(env, "checkout.session.completed", sessionObject(payment, "complete", "paid"));
    await env.runInbox();

    const mine = await inbox(analyst);
    const theirs = await inbox(outsider);

    expect(mine.statusCode).toBe(200);
    expect(
      mine.json().data.some((e: { payment_id: string | null }) => e.payment_id === payment.id),
    ).toBe(true);
    expect(
      theirs.json().data.some((e: { payment_id: string | null }) => e.payment_id === payment.id),
    ).toBe(false);
  });
});
