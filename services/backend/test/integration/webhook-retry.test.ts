import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { setMerchantScope, withTransaction } from "../../src/db/tenant.ts";
import {
  createEventsEnvironment,
  type EventsEnvironment,
  INBOX_MAX_ATTEMPTS,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";
import {
  createPayment,
  inboxRecord,
  payAtProvider,
  paymentDetail,
  postEvent,
  sessionObject,
} from "./flows.ts";

// Repeating a webhook that failed (ADR 0039): a person who owns or administers a merchant asks for
// one set-aside event to be tried once more, without the event being made again and without the
// failed payment being reopened. The worker still asks the provider before it books anything.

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

interface Failed {
  readonly eventId: string;
  readonly inboxId: string;
  readonly paymentId: string;
}

/**
 * A payment the provider says is paid, whose "completed" notification has been set aside as failed:
 * the state the worker leaves after it ran out of attempts, written by hand so a test does not have
 * to engineer a failure. The row carries the merchant, as the worker now writes it.
 */
async function failedPaidEvent(shop: Shop): Promise<Failed> {
  const payment = await createPayment(env, shop.developer);
  await payAtProvider(env, payment);
  const { eventId } = await postEvent(
    env,
    "checkout.session.completed",
    sessionObject(payment, "complete", "paid"),
  );
  const row = await env.admin.query<{ id: string }>(
    `UPDATE webhook_inbox
     SET status = 'failed', attempts = $2, last_error = 'the provider was down',
         merchant_id = $3, payment_id = $4, processed_at = now()
     WHERE provider_event_id = $1
     RETURNING id`,
    [eventId, INBOX_MAX_ATTEMPTS, shop.merchant.id, payment.id],
  );
  const id = row.rows[0]?.id;
  if (id === undefined) {
    throw new Error("the event was not stored");
  }
  return { eventId, inboxId: id, paymentId: payment.id };
}

async function retry(user: TestUser, inboxId: string) {
  const response = await env.app.inject({
    method: "POST",
    url: `/v1/webhooks/inbox/${inboxId}/retry`,
    headers: await user.headers(),
  });
  return { status: response.statusCode, json: () => response.json() };
}

async function listInbox(user: TestUser) {
  const response = await env.app.inject({
    method: "GET",
    url: "/v1/webhooks/inbox?limit=100",
    headers: await user.headers(),
  });
  return response.json().data as { id: string; status: string; attempts: number }[];
}

async function auditEntries(merchantId: string) {
  const result = await env.admin.query<{
    action: string;
    actor_user_id: string;
    target: string;
    detail: Record<string, unknown>;
  }>(
    "SELECT action, actor_user_id, target, detail FROM audit_log WHERE merchant_id = $1 AND action = 'webhook.retried' ORDER BY id",
    [merchantId],
  );
  return result.rows;
}

describe("the worker leaves a failed event where its merchant can see it", () => {
  test("an event set aside after its last attempt carries the merchant and the payment", async () => {
    const shop = await createShop();
    const poisoned = await createPayment(env, shop.developer);
    await payAtProvider(env, poisoned);
    // Signed by the provider, but for another amount than the one it holds for the payment:
    // the worker's confirmation refuses it, every time.
    const bad = await postEvent(
      env,
      "checkout.session.completed",
      sessionObject({ ...poisoned, amount_minor: 999_999 }, "complete", "paid"),
    );

    for (let run = 0; run < INBOX_MAX_ATTEMPTS; run += 1) {
      await env.runInbox();
    }

    expect(await inboxRecord(env, bad.eventId)).toMatchObject({
      status: "failed",
      merchant_id: shop.merchant.id,
      payment_id: poisoned.id,
    });
    const listed = await listInbox(shop.developer);
    expect(listed.filter((row) => row.status === "failed")).toHaveLength(1);
  });

  test("so does one whose ledger check only fails when the worker forces the deferred checks", async () => {
    // The ledger and state-machine checks are deferred; the worker fires them inside its savepoint
    // (SET CONSTRAINTS ALL IMMEDIATE), after handling returned. That failure is tied to a payment too.
    const shop = await createShop();
    const payment = await createPayment(env, shop.developer);
    await payAtProvider(env, payment);
    const { eventId } = await postEvent(
      env,
      "checkout.session.completed",
      sessionObject(payment, "complete", "paid"),
    );
    await env.admin.query(`
      CREATE FUNCTION test_refuse_ledger() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'ledger refused by the test'; END $$`);
    await env.admin.query(`
      CREATE CONSTRAINT TRIGGER test_refuse_ledger AFTER INSERT ON ledger_entries
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION test_refuse_ledger()`);
    try {
      for (let run = 0; run < INBOX_MAX_ATTEMPTS; run += 1) {
        await env.runInbox();
      }
    } finally {
      await env.admin.query("DROP TRIGGER test_refuse_ledger ON ledger_entries");
      await env.admin.query("DROP FUNCTION test_refuse_ledger()");
    }

    expect(await inboxRecord(env, eventId)).toMatchObject({
      status: "failed",
      last_error: "ledger refused by the test",
      merchant_id: shop.merchant.id,
      payment_id: payment.id,
    });
  });

  test("another merchant does not see it", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const failed = await failedPaidEvent(shop);

    const theirs = await listInbox(stranger.owner);

    expect(theirs.map((row) => row.id)).not.toContain(failed.inboxId);
  });
});

describe("repeating a failed event", () => {
  test.each(["owner", "admin"] as const)(
    "%s sends it back to the worker, which books it",
    async (role) => {
      const shop = await createShop();
      const failed = await failedPaidEvent(shop);

      const answer = await retry(shop[role], failed.inboxId);
      const queued = await inboxRecord(env, failed.eventId);
      const summary = await env.runInbox();
      const done = await inboxRecord(env, failed.eventId);

      expect(answer.status).toBe(200);
      expect(answer.json().data).toEqual({ id: failed.inboxId, status: "received" });
      expect(queued).toMatchObject({ status: "received", attempts: INBOX_MAX_ATTEMPTS });
      expect(summary.processed).toBeGreaterThanOrEqual(1);
      expect(done).toMatchObject({ status: "processed", outcome: "applied", last_error: null });
      expect((await paymentDetail(env, shop.developer, failed.paymentId)).status).toBe("paid");
    },
  );

  test("the worker takes it next: the retry makes it due now, whatever the row said", async () => {
    const shop = await createShop();
    const failed = await failedPaidEvent(shop);
    await env.admin.query(
      "UPDATE webhook_inbox SET next_attempt_at = now() + interval '30 days' WHERE id = $1",
      [failed.inboxId],
    );

    await retry(shop.owner, failed.inboxId);

    const row = await env.admin.query<{ due: boolean; recent: boolean }>(
      `SELECT next_attempt_at <= now() AS due, next_attempt_at > now() - interval '1 minute' AS recent
       FROM webhook_inbox WHERE id = $1`,
      [failed.inboxId],
    );
    expect(row.rows[0]).toEqual({ due: true, recent: true });
  });

  test("the time it was set aside is cleared, and stamped again when the worker finishes", async () => {
    const shop = await createShop();
    const failed = await failedPaidEvent(shop);
    const before = await env.admin.query<{ processed_at: Date | null }>(
      "SELECT processed_at FROM webhook_inbox WHERE id = $1",
      [failed.inboxId],
    );

    await retry(shop.owner, failed.inboxId);
    const queued = await env.admin.query<{ processed_at: Date | null }>(
      "SELECT processed_at FROM webhook_inbox WHERE id = $1",
      [failed.inboxId],
    );
    await env.runInbox();
    const after = await env.admin.query<{ processed_at: Date | null }>(
      "SELECT processed_at FROM webhook_inbox WHERE id = $1",
      [failed.inboxId],
    );

    expect(before.rows[0]?.processed_at).toBeInstanceOf(Date);
    expect(queued.rows[0]?.processed_at).toBeNull();
    expect(after.rows[0]?.processed_at).toBeInstanceOf(Date);
  });

  test("it is tried once, not given a fresh set of attempts, and is set aside again if it fails", async () => {
    const shop = await createShop();
    const payment = await createPayment(env, shop.developer);
    await payAtProvider(env, payment);
    const bad = await postEvent(
      env,
      "checkout.session.completed",
      sessionObject({ ...payment, amount_minor: 999_999 }, "complete", "paid"),
    );
    for (let run = 0; run < INBOX_MAX_ATTEMPTS; run += 1) {
      await env.runInbox();
    }
    const failed = await env.admin.query<{ id: string }>(
      "SELECT id FROM webhook_inbox WHERE provider_event_id = $1",
      [bad.eventId],
    );
    const inboxId = failed.rows[0]?.id ?? "";

    const answer = await retry(shop.owner, inboxId);
    const summary = await env.runInbox();

    expect(answer.status).toBe(200);
    expect(summary).toMatchObject({ processed: 0, failed: 1 });
    expect(await inboxRecord(env, bad.eventId)).toMatchObject({
      status: "failed",
      attempts: INBOX_MAX_ATTEMPTS + 1,
    });
    expect((await paymentDetail(env, shop.developer, payment.id)).status).toBe("open");
  });

  test("an event the provider does not back up is closed as ignored, and cannot be sent back again", async () => {
    // The provider says the session is still open while the event says it is paid: not confirmed,
    // so the worker ignores it. That is not "failed again": the row leaves the failed state.
    const shop = await createShop();
    const payment = await createPayment(env, shop.developer);
    const { eventId } = await postEvent(
      env,
      "checkout.session.completed",
      sessionObject(payment, "complete", "paid"),
    );
    const row = await env.admin.query<{ id: string }>(
      `UPDATE webhook_inbox
       SET status = 'failed', attempts = $2, merchant_id = $3, payment_id = $4,
           processed_at = now(), last_error = 'x'
       WHERE provider_event_id = $1
       RETURNING id`,
      [eventId, INBOX_MAX_ATTEMPTS, shop.merchant.id, payment.id],
    );
    const inboxId = row.rows[0]?.id ?? "";

    const first = await retry(shop.owner, inboxId);
    await env.runInbox();
    const again = await retry(shop.owner, inboxId);

    expect(first.status).toBe(200);
    expect(await inboxRecord(env, eventId)).toMatchObject({
      status: "ignored",
      outcome: "not_confirmed_by_provider",
    });
    expect(again.status).toBe(409);
    expect((await paymentDetail(env, shop.developer, payment.id)).status).toBe("open");
  });

  test("it never reopens a payment that failed here", async () => {
    // ADR 0018: a payment the provider later says was paid is for a person to decide. Repeating an
    // event about it changes nothing about that.
    const shop = await createShop();
    const payment = await createPayment(env, shop.developer);
    await env.simulator.setStatus(payment.provider_payment_id, "pending");
    await env.runInbox();
    await env.simulator.failAsyncPayment(payment.provider_payment_id);
    await env.runInbox();
    await payAtProvider(env, payment);
    const { eventId } = await postEvent(
      env,
      "checkout.session.completed",
      sessionObject(payment, "complete", "paid"),
    );
    const row = await env.admin.query<{ id: string }>(
      `UPDATE webhook_inbox
       SET status = 'failed', attempts = $2, merchant_id = $3, payment_id = $4,
           processed_at = now(), last_error = 'x'
       WHERE provider_event_id = $1
       RETURNING id`,
      [eventId, INBOX_MAX_ATTEMPTS, shop.merchant.id, payment.id],
    );

    await retry(shop.owner, row.rows[0]?.id ?? "");
    await env.runInbox();

    expect((await paymentDetail(env, shop.developer, payment.id)).status).toBe("failed");
  });

  test("it is written to the audit log, with who asked and which event", async () => {
    const shop = await createShop();
    const failed = await failedPaidEvent(shop);

    await retry(shop.admin, failed.inboxId);
    const entries = await auditEntries(shop.merchant.id);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: "webhook.retried",
      target: failed.inboxId,
      detail: { event_id: failed.eventId, attempts: INBOX_MAX_ATTEMPTS },
    });
    expect(entries[0]?.actor_user_id).toBe(shop.admin.id);
  });

  test.each(["developer", "analyst", "support"] as const)("a %s may not", async (role) => {
    const shop = await createShop();
    const failed = await failedPaidEvent(shop);

    const answer = await retry(shop[role], failed.inboxId);

    expect(answer.status).toBe(403);
    expect((await inboxRecord(env, failed.eventId))?.status).toBe("failed");
  });

  test("an event of another merchant is not found, whoever asks", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const failed = await failedPaidEvent(shop);

    const answer = await retry(stranger.owner, failed.inboxId);

    expect(answer.status).toBe(404);
    expect((await inboxRecord(env, failed.eventId))?.status).toBe("failed");
  });

  test("an event that is not failed is refused with a conflict", async () => {
    const shop = await createShop();
    const failed = await failedPaidEvent(shop);
    await retry(shop.owner, failed.inboxId);

    const again = await retry(shop.owner, failed.inboxId);

    expect(again.status).toBe(409);
    expect(again.json().error.code).toBe("not_failed");
  });

  test.each([
    ["an id that does not exist", "999999999"],
    ["an id that is not a number", "abc"],
    ["an id past bigint", "99999999999999999999"],
  ])("%s is a bad request or not found, never a server error", async (_case, id) => {
    const shop = await createShop();

    const answer = await retry(shop.owner, id);

    expect([400, 404]).toContain(answer.status);
  });

  test("two people asking at once queue it once: one succeeds, the other is told it is not failed", async () => {
    const shop = await createShop();
    const failed = await failedPaidEvent(shop);

    const answers = await Promise.all([
      retry(shop.owner, failed.inboxId),
      retry(shop.admin, failed.inboxId),
    ]);

    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect(await auditEntries(shop.merchant.id)).toHaveLength(1);
  });
});

describe("what the database allows the API role to do to an inbox row", () => {
  async function asApp<Result>(
    merchantId: string,
    work: (client: import("pg").PoolClient) => Promise<Result>,
  ): Promise<Result> {
    return withTransaction(env.appPool, async (client) => {
      await setMerchantScope(client, merchantId);
      return work(client);
    });
  }

  test("it can send its own merchant's failed event back to the queue", async () => {
    const shop = await createShop();
    const failed = await failedPaidEvent(shop);

    const result = await asApp(shop.merchant.id, (client) =>
      client.query(
        "UPDATE webhook_inbox SET status = 'received' WHERE id = $1 AND status = 'failed'",
        [failed.inboxId],
      ),
    );

    expect(result.rowCount).toBe(1);
  });

  test("it cannot touch another merchant's event", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const failed = await failedPaidEvent(shop);

    const result = await asApp(stranger.merchant.id, (client) =>
      client.query("UPDATE webhook_inbox SET status = 'received' WHERE id = $1", [failed.inboxId]),
    );

    expect(result.rowCount).toBe(0);
  });

  test("it cannot touch an event that is not failed", async () => {
    const shop = await createShop();
    const payment = await createPayment(env, shop.developer);
    const { eventId } = await postEvent(
      env,
      "checkout.session.completed",
      sessionObject(payment, "complete", "paid"),
    );
    await env.admin.query(
      "UPDATE webhook_inbox SET merchant_id = $2, payment_id = $3 WHERE provider_event_id = $1",
      [eventId, shop.merchant.id, payment.id],
    );
    const waiting = await env.admin.query<{ id: string }>(
      "SELECT id FROM webhook_inbox WHERE provider_event_id = $1",
      [eventId],
    );

    const result = await asApp(shop.merchant.id, (client) =>
      client.query("UPDATE webhook_inbox SET status = 'received' WHERE id = $1", [
        waiting.rows[0]?.id,
      ]),
    );

    expect(result.rowCount).toBe(0);
  });

  test.each([
    ["mark it processed", "status = 'processed'"],
    ["mark it ignored", "status = 'ignored'"],
    ["leave it failed", "status = 'failed'"],
  ])("it cannot %s", async (_case, assignment) => {
    const shop = await createShop();
    const failed = await failedPaidEvent(shop);

    await expect(
      asApp(shop.merchant.id, (client) =>
        client.query(`UPDATE webhook_inbox SET ${assignment} WHERE id = $1`, [failed.inboxId]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    expect((await inboxRecord(env, failed.eventId))?.status).toBe("failed");
  });

  test.each([
    ["the attempts", "attempts = 0"],
    ["the time the worker takes it, to jump the queue", "next_attempt_at = '-infinity'"],
    ["the time the worker takes it, to park it for ever", "next_attempt_at = 'infinity'"],
    ["the payload", "payload = '{}'::jsonb"],
    ["the time it was set aside", "processed_at = NULL"],
    ["the error", "last_error = NULL"],
    ["the merchant", "merchant_id = NULL"],
  ])("it cannot rewrite %s", async (_case, assignment) => {
    const shop = await createShop();
    const failed = await failedPaidEvent(shop);

    await expect(
      asApp(shop.merchant.id, (client) =>
        // Sent back as well, so the row check is satisfied and only the column's grant can refuse.
        client.query(`UPDATE webhook_inbox SET status = 'received', ${assignment} WHERE id = $1`, [
          failed.inboxId,
        ]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    expect((await inboxRecord(env, failed.eventId))?.status).toBe("failed");
  });

  test("it cannot delete one", async () => {
    const shop = await createShop();
    const failed = await failedPaidEvent(shop);

    await expect(
      asApp(shop.merchant.id, (client) =>
        client.query("DELETE FROM webhook_inbox WHERE id = $1", [failed.inboxId]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });
});

describe("the time an event was set aside cannot be forged", () => {
  async function asSystem(work: (client: import("pg").PoolClient) => Promise<unknown>) {
    return withTransaction(env.systemPool, work);
  }

  test("sending it back clears the time whatever the statement says", async () => {
    const shop = await createShop();
    const failed = await failedPaidEvent(shop);

    await asSystem((client) =>
      client.query(
        "UPDATE webhook_inbox SET status = 'received', processed_at = '1970-01-01' WHERE id = $1",
        [failed.inboxId],
      ),
    );

    const row = await env.admin.query<{ processed_at: Date | null }>(
      "SELECT processed_at FROM webhook_inbox WHERE id = $1",
      [failed.inboxId],
    );
    expect(row.rows[0]?.processed_at).toBeNull();
  });

  test("sending it back also makes it due now, whatever the statement says", async () => {
    const shop = await createShop();
    const failed = await failedPaidEvent(shop);

    await asSystem((client) =>
      client.query(
        "UPDATE webhook_inbox SET status = 'received', next_attempt_at = 'infinity' WHERE id = $1",
        [failed.inboxId],
      ),
    );

    const row = await env.admin.query<{ due: boolean }>(
      "SELECT next_attempt_at <= now() AS due FROM webhook_inbox WHERE id = $1",
      [failed.inboxId],
    );
    expect(row.rows[0]?.due).toBe(true);
  });

  test("without sending it back, the time still cannot be changed once set", async () => {
    const shop = await createShop();
    const failed = await failedPaidEvent(shop);

    await expect(
      asSystem((client) =>
        client.query("UPDATE webhook_inbox SET processed_at = '1970-01-01' WHERE id = $1", [
          failed.inboxId,
        ]),
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  test("a processed event cannot be sent back to be backdated and deleted", async () => {
    const shop = await createShop();
    const failed = await failedPaidEvent(shop);
    await env.admin.query("ALTER TABLE webhook_inbox DISABLE TRIGGER webhook_inbox_processed_at");
    await env.admin.query(
      "UPDATE webhook_inbox SET status = 'processed', processed_at = now() WHERE id = $1",
      [failed.inboxId],
    );
    await env.admin.query("ALTER TABLE webhook_inbox ENABLE TRIGGER webhook_inbox_processed_at");

    await expect(
      asSystem((client) =>
        client.query("UPDATE webhook_inbox SET processed_at = '1970-01-01' WHERE id = $1", [
          failed.inboxId,
        ]),
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});
