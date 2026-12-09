import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { setMerchantScope, withTransaction } from "../../src/db/tenant.ts";
import { ALERT_MESSAGES } from "../../src/shared/alert-messages.ts";
import { reconcile, recordFinding } from "../../src/worker/reconcile.ts";
import {
  createEventsEnvironment,
  type EventsEnvironment,
  ORPHAN_AFTER_SECONDS,
  REFUND_AFTER_SECONDS,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";
import { createPayment, ledgerSum, paymentDetail } from "./flows.ts";

// The review queue (ADR 0040): a payment that failed here and that the provider says was paid is
// kept as a finding, a person who owns or administers the merchant reads it and acknowledges it
// with a note, and reconciliation stops looking at it. Nothing here ever reopens the payment.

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

/** A payment that failed here (a settle-later payment that did not settle) and that the provider then paid. */
async function failedButPaid(shop: Shop): Promise<string> {
  const payment = await createPayment(env, shop.developer);
  await env.simulator.setStatus(payment.provider_payment_id, "pending");
  await env.simulator.failAsyncPayment(payment.provider_payment_id);
  await env.runInbox();
  // The failure was false: the provider is paid after all, and its news is held.
  await env.simulator.setDelivery({ mode: "held" });
  await env.simulator.setStatus(payment.provider_payment_id, "paid");
  return payment.id;
}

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

interface Review {
  payment_id: string;
  amount_minor: number;
  currency: string;
  found_at: string;
  last_seen_at: string;
  acknowledged_at: string | null;
  note: string | null;
}

async function listReviews(user: TestUser) {
  const response = await env.app.inject({
    method: "GET",
    url: "/v1/reviews",
    headers: await user.headers(),
  });
  return {
    status: response.statusCode,
    data: (response.statusCode === 200 ? response.json().data : []) as Review[],
    body: response.body,
  };
}

const SECOND_MS = 1000;

/** A session whose second factor was verified `secondsAgo` seconds ago (a minute, by default). */
function steppedUp(user: TestUser, secondsAgo = 60) {
  return user.headers({ aal: "aal2", totpAt: new Date(Date.now() - secondsAgo * SECOND_MS) });
}

async function acknowledge(
  user: TestUser,
  paymentId: string,
  payload: unknown,
  headers?: Promise<{ authorization: string }>,
) {
  const response = await env.app.inject({
    method: "POST",
    url: `/v1/reviews/${paymentId}/acknowledge`,
    headers: await (headers ?? steppedUp(user)),
    payload: payload as object,
  });
  return { status: response.statusCode, json: () => response.json() };
}

async function reviewRow(paymentId: string) {
  const result = await env.admin.query<{
    merchant_id: string;
    found_at: Date;
    last_seen_at: Date;
    acknowledged_at: Date | null;
    note: string | null;
  }>(
    "SELECT merchant_id, found_at, last_seen_at, acknowledged_at, note FROM payment_reviews WHERE payment_id = $1",
    [paymentId],
  );
  return result.rows[0];
}

describe("reconciliation keeps what it finds", () => {
  test("a payment that failed here and was paid at the provider gets one open review, and stays failed", async () => {
    const shop = await createShop();
    const paymentId = await failedButPaid(shop);

    const { reported } = await reconcileAndListReported();
    const first = await reviewRow(paymentId);
    await reconcileAndListReported();
    const second = await reviewRow(paymentId);

    expect(reported).toContain(paymentId);
    expect(first).toMatchObject({
      merchant_id: shop.merchant.id,
      acknowledged_at: null,
      note: null,
    });
    expect(second?.found_at).toEqual(first?.found_at);
    expect(second?.last_seen_at.getTime()).toBeGreaterThanOrEqual(
      first?.last_seen_at.getTime() ?? 0,
    );
    const count = await env.admin.query("SELECT 1 FROM payment_reviews WHERE payment_id = $1", [
      paymentId,
    ]);
    expect(count.rowCount).toBe(1);
    expect((await paymentDetail(env, shop.developer, paymentId)).status).toBe("failed");
  });

  test("a failure the provider still agrees with gets none", async () => {
    const shop = await createShop();
    const payment = await createPayment(env, shop.developer);
    await env.simulator.setStatus(payment.provider_payment_id, "pending");
    await env.simulator.failAsyncPayment(payment.provider_payment_id);
    await env.runInbox();

    await reconcileAndListReported();

    expect(await reviewRow(payment.id)).toBeUndefined();
  });

  test("an acknowledged one is not looked at again: no alert, and its mark does not move", async () => {
    const shop = await createShop();
    const paymentId = await failedButPaid(shop);
    await reconcileAndListReported();
    await acknowledge(shop.owner, paymentId, { note: "Refunded at the provider by hand." });
    const before = await reviewRow(paymentId);

    const { summary, reported } = await reconcileAndListReported();
    const after = await reviewRow(paymentId);

    expect(reported).not.toContain(paymentId);
    expect(after?.last_seen_at).toEqual(before?.last_seen_at);
    // Not looked at, which is not the same as looked at and refused: that would be an error here.
    expect(summary.errors).toBe(0);
  });
});

describe("when the finding cannot be kept", () => {
  test("the alert is still logged, and the failure is counted, never silent", async () => {
    // A worker started before the migration, a grant mistake, a transient error: the alert is the
    // signal that money arrived unbooked, and it must not depend on the table.
    const shop = await createShop();
    const paymentId = await failedButPaid(shop);
    await env.admin.query(`
      CREATE FUNCTION test_refuse_review() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'review refused by the test'; END $$`);
    await env.admin.query(`
      CREATE TRIGGER test_refuse_review BEFORE INSERT ON payment_reviews
      FOR EACH ROW EXECUTE FUNCTION test_refuse_review()`);
    let result: Awaited<ReturnType<typeof reconcileAndListReported>>;
    try {
      result = await reconcileAndListReported();
    } finally {
      await env.admin.query("DROP TRIGGER test_refuse_review ON payment_reviews");
      await env.admin.query("DROP FUNCTION test_refuse_review()");
    }

    expect(result.reported).toContain(paymentId);
    expect(result.summary.errors).toBeGreaterThanOrEqual(1);
    expect(await reviewRow(paymentId)).toBeUndefined();
  });

  test("a finding acknowledged while the worker was about to refresh it is left alone, without an error", async () => {
    const shop = await createShop();
    const paymentId = await failedButPaid(shop);
    await reconcileAndListReported();
    await acknowledge(shop.owner, paymentId, { note: "Done." });
    const before = await reviewRow(paymentId);

    await expect(
      recordFinding(env.systemPool, { id: paymentId, merchant_id: shop.merchant.id }),
    ).resolves.toBeUndefined();

    expect(await reviewRow(paymentId)).toEqual(before);
  });
});

describe("who reads the queue", () => {
  test.each(["owner", "admin", "analyst"] as const)("%s may", async (role) => {
    const shop = await createShop();
    const paymentId = await failedButPaid(shop);
    await reconcileAndListReported();

    const answer = await listReviews(shop[role]);

    expect(answer.status).toBe(200);
    expect(answer.data.map((review) => review.payment_id)).toContain(paymentId);
  });

  test.each(["developer", "support"] as const)("a %s may not", async (role) => {
    const shop = await createShop();

    const answer = await listReviews(shop[role]);

    expect(answer.status).toBe(403);
  });

  test("another merchant sees none of it", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const paymentId = await failedButPaid(shop);
    await reconcileAndListReported();

    const theirs = await listReviews(stranger.owner);

    expect(theirs.status).toBe(200);
    expect(theirs.data.map((review) => review.payment_id)).not.toContain(paymentId);
  });

  test("an entry says the payment, the amount and the marks, and nothing about the customer", async () => {
    const shop = await createShop();
    const paymentId = await failedButPaid(shop);
    await reconcileAndListReported();

    const answer = await listReviews(shop.owner);
    const review = answer.data.find((entry) => entry.payment_id === paymentId);

    expect(review).toEqual({
      payment_id: paymentId,
      amount_minor: expect.any(Number),
      currency: "EUR",
      found_at: expect.any(String),
      last_seen_at: expect.any(String),
      acknowledged_at: null,
      note: null,
    });
  });
});

describe("acknowledging a finding", () => {
  test.each(["owner", "admin"] as const)(
    "%s does, with a note, and the payment stays failed",
    async (role) => {
      const shop = await createShop();
      const paymentId = await failedButPaid(shop);
      await reconcileAndListReported();
      const ledgerBefore = await ledgerSum(env);

      const answer = await acknowledge(shop[role], paymentId, {
        note: "  Refunded at the provider.  ",
      });

      expect(answer.status).toBe(200);
      expect(answer.json().data).toEqual({ payment_id: paymentId });
      expect(await reviewRow(paymentId)).toMatchObject({
        note: "Refunded at the provider.",
        acknowledged_at: expect.any(Date),
      });
      expect((await paymentDetail(env, shop.developer, paymentId)).status).toBe("failed");
      expect(await ledgerSum(env)).toBe(ledgerBefore);
    },
  );

  test("an analyst may read the queue and may not acknowledge", async () => {
    const shop = await createShop();
    const paymentId = await failedButPaid(shop);
    await reconcileAndListReported();

    const answer = await acknowledge(shop.analyst, paymentId, { note: "Seen." });

    expect(answer.status).toBe(403);
    expect((await reviewRow(paymentId))?.acknowledged_at).toBeNull();
  });

  test.each([
    ["no note", {}],
    ["an empty note", { note: "" }],
    ["a note of spaces", { note: "    " }],
    ["a note over 500 characters", { note: "x".repeat(501) }],
    ["a note with a control character", { note: "Seen\u0000" }],
    ["a note with a line break", { note: "Seen\nRefunded" }],
    ["a note of an invisible character only", { note: "⠀⠀" }],
    ["a note that is not text", { note: 5 }],
    ["a field that does not exist", { note: "Seen", acknowledged_at: "1970-01-01" }],
  ])("%s is refused and nothing is written", async (_case, payload) => {
    const shop = await createShop();
    const paymentId = await failedButPaid(shop);
    await reconcileAndListReported();

    const answer = await acknowledge(shop.owner, paymentId, payload);

    expect(answer.status).toBe(400);
    expect((await reviewRow(paymentId))?.acknowledged_at).toBeNull();
  });

  test.each([
    ["no second factor at all", undefined],
    ["a second factor too old", 600],
  ])("%s is refused with step_up_required, and nothing is written", async (_case, age) => {
    const shop = await createShop();
    const paymentId = await failedButPaid(shop);
    await reconcileAndListReported();
    const headers =
      age === undefined ? shop.owner.headers({ aal: "aal1" }) : steppedUp(shop.owner, age);

    const answer = await acknowledge(shop.owner, paymentId, { note: "Seen." }, headers);

    expect(answer.status).toBe(403);
    expect(answer.json().error.code).toBe("step_up_required");
    expect((await reviewRow(paymentId))?.acknowledged_at).toBeNull();
  });

  test("a note of 500 characters is kept whole", async () => {
    const shop = await createShop();
    const paymentId = await failedButPaid(shop);
    await reconcileAndListReported();

    const answer = await acknowledge(shop.owner, paymentId, { note: "x".repeat(500) });

    expect(answer.status).toBe(200);
    expect((await reviewRow(paymentId))?.note).toHaveLength(500);
  });

  test("one already acknowledged is a conflict, and its first note stays", async () => {
    const shop = await createShop();
    const paymentId = await failedButPaid(shop);
    await reconcileAndListReported();
    await acknowledge(shop.owner, paymentId, { note: "First." });

    const again = await acknowledge(shop.admin, paymentId, { note: "Second." });

    expect(again.status).toBe(409);
    expect(again.json().error.code).toBe("already_acknowledged");
    expect((await reviewRow(paymentId))?.note).toBe("First.");
  });

  test("two people at once: one succeeds, the other is told, and one audit entry is written", async () => {
    const shop = await createShop();
    const paymentId = await failedButPaid(shop);
    await reconcileAndListReported();

    const answers = await Promise.all([
      acknowledge(shop.owner, paymentId, { note: "Mine." }),
      acknowledge(shop.admin, paymentId, { note: "Mine too." }),
    ]);

    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    const audit = await env.admin.query(
      "SELECT 1 FROM audit_log WHERE merchant_id = $1 AND action = 'review.acknowledged'",
      [shop.merchant.id],
    );
    expect(audit.rowCount).toBe(1);
  });

  test("a payment with no finding, another merchant's, or an id that is not one", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const paymentId = await failedButPaid(shop);
    await reconcileAndListReported();
    const noFinding = await createPayment(env, shop.developer);

    expect((await acknowledge(shop.owner, noFinding.id, { note: "x" })).status).toBe(404);
    expect((await acknowledge(stranger.owner, paymentId, { note: "x" })).status).toBe(404);
    expect((await acknowledge(shop.owner, "not-an-id", { note: "x" })).status).toBe(400);
    expect((await reviewRow(paymentId))?.acknowledged_at).toBeNull();
  });

  test("the audit entry says who and which payment, and the length of the note, never its text", async () => {
    const shop = await createShop();
    const paymentId = await failedButPaid(shop);
    await reconcileAndListReported();

    await acknowledge(shop.admin, paymentId, { note: "Customer asked for a refund by phone" });

    const audit = await env.admin.query<{
      actor_user_id: string;
      target: string;
      detail: Record<string, unknown>;
    }>(
      "SELECT actor_user_id, target, detail FROM audit_log WHERE merchant_id = $1 AND action = 'review.acknowledged'",
      [shop.merchant.id],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({
      actor_user_id: shop.admin.id,
      target: paymentId,
      detail: { note_length: 36 },
    });
    expect(JSON.stringify(audit.rows[0]?.detail)).not.toContain("phone");
  });
});

describe("what the database allows", () => {
  async function asRole<Result>(
    pool: typeof env.appPool,
    merchantId: string,
    work: (client: import("pg").PoolClient) => Promise<Result>,
  ): Promise<Result> {
    return withTransaction(pool, async (client) => {
      await setMerchantScope(client, merchantId);
      return work(client);
    });
  }

  async function reviewed(): Promise<{ shop: Shop; paymentId: string }> {
    const shop = await createShop();
    const paymentId = await failedButPaid(shop);
    await reconcileAndListReported();
    return { shop, paymentId };
  }

  test("the API role can read its merchant's reviews and no one else's", async () => {
    const { shop, paymentId } = await reviewed();
    const stranger = await createShop();

    const own = await asRole(env.appPool, shop.merchant.id, (client) =>
      client.query("SELECT payment_id FROM payment_reviews"),
    );
    const theirs = await asRole(env.appPool, stranger.merchant.id, (client) =>
      client.query("SELECT payment_id FROM payment_reviews WHERE payment_id = $1", [paymentId]),
    );

    expect(own.rows.map((row) => row.payment_id)).toContain(paymentId);
    expect(theirs.rowCount).toBe(0);
  });

  test("the API role cannot make a review", async () => {
    const shop = await createShop();
    const payment = await createPayment(env, shop.developer);

    await expect(
      asRole(env.appPool, shop.merchant.id, (client) =>
        client.query(
          "INSERT INTO payment_reviews (payment_id, merchant_id, reason) VALUES ($1, $2, 'failed_but_paid')",
          [payment.id, shop.merchant.id],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  test.each([
    ["the time it was acknowledged", "acknowledged_at = '1970-01-01'"],
    ["when it was found", "found_at = '1970-01-01'"],
    ["when it was last seen", "last_seen_at = '1970-01-01'"],
    ["its merchant", "merchant_id = merchant_id"],
    ["its reason", "reason = 'failed_but_paid'"],
  ])("the API role cannot write %s", async (_case, assignment) => {
    const { shop, paymentId } = await reviewed();

    await expect(
      asRole(env.appPool, shop.merchant.id, (client) =>
        client.query(`UPDATE payment_reviews SET note = 'x', ${assignment} WHERE payment_id = $1`, [
          paymentId,
        ]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  test("the API role cannot delete one", async () => {
    const { shop, paymentId } = await reviewed();

    await expect(
      asRole(env.appPool, shop.merchant.id, (client) =>
        client.query("DELETE FROM payment_reviews WHERE payment_id = $1", [paymentId]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  test("the API role cannot acknowledge another merchant's", async () => {
    const { paymentId } = await reviewed();
    const stranger = await createShop();

    const result = await asRole(env.appPool, stranger.merchant.id, (client) =>
      client.query("UPDATE payment_reviews SET note = 'x' WHERE payment_id = $1", [paymentId]),
    );

    expect(result.rowCount).toBe(0);
  });

  test("the last-seen mark is the database's too, whatever the worker writes", async () => {
    const { shop, paymentId } = await reviewed();

    await asRole(env.systemPool, shop.merchant.id, (client) =>
      client.query("UPDATE payment_reviews SET last_seen_at = '1970-01-01' WHERE payment_id = $1", [
        paymentId,
      ]),
    );

    const row = await env.admin.query<{ recent: boolean }>(
      "SELECT last_seen_at > now() - interval '1 minute' AS recent FROM payment_reviews WHERE payment_id = $1",
      [paymentId],
    );
    expect(row.rows[0]?.recent).toBe(true);
  });

  test("the time of the acknowledgement is the database's, whatever the caller does", async () => {
    const { shop, paymentId } = await reviewed();

    await asRole(env.appPool, shop.merchant.id, (client) =>
      client.query("UPDATE payment_reviews SET note = 'Seen.' WHERE payment_id = $1", [paymentId]),
    );

    const row = await env.admin.query<{ recent: boolean }>(
      `SELECT acknowledged_at > now() - interval '1 minute' AS recent
       FROM payment_reviews WHERE payment_id = $1`,
      [paymentId],
    );
    expect(row.rows[0]?.recent).toBe(true);
  });

  test("an acknowledged review cannot be changed again, by the API role or the worker's", async () => {
    const { shop, paymentId } = await reviewed();
    await acknowledge(shop.owner, paymentId, { note: "First." });

    const byApp = await asRole(env.appPool, shop.merchant.id, (client) =>
      client.query("UPDATE payment_reviews SET note = 'Second.' WHERE payment_id = $1", [
        paymentId,
      ]),
    );
    const bySystem = asRole(env.systemPool, shop.merchant.id, (client) =>
      client.query("UPDATE payment_reviews SET last_seen_at = now() WHERE payment_id = $1", [
        paymentId,
      ]),
    );

    expect(byApp.rowCount).toBe(0);
    await expect(bySystem).resolves.toMatchObject({ rowCount: 0 });
    expect((await reviewRow(paymentId))?.note).toBe("First.");
  });

  test("not even the table's owner can change an acknowledged review", async () => {
    const { shop, paymentId } = await reviewed();
    await acknowledge(shop.owner, paymentId, { note: "First." });

    await expect(
      env.admin.query("UPDATE payment_reviews SET note = 'Second.' WHERE payment_id = $1", [
        paymentId,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
  });

  test("the worker's role cannot acknowledge, nor write a note", async () => {
    const { shop, paymentId } = await reviewed();

    await expect(
      asRole(env.systemPool, shop.merchant.id, (client) =>
        client.query("UPDATE payment_reviews SET note = 'x' WHERE payment_id = $1", [paymentId]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  test("the worker's role can only make a review for a payment that failed, in the merchant it is working in", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const open = await createPayment(env, shop.developer);
    const failed = await failedButPaid(shop);
    const insert = (merchantId: string, paymentId: string) =>
      asRole(env.systemPool, merchantId, (client) =>
        client.query(
          "INSERT INTO payment_reviews (payment_id, merchant_id, reason) VALUES ($1, $2, 'failed_but_paid')",
          [paymentId, shop.merchant.id],
        ),
      );

    await expect(insert(shop.merchant.id, open.id)).rejects.toMatchObject({ code: "42501" });
    await expect(insert(stranger.merchant.id, failed)).rejects.toMatchObject({ code: "42501" });
    await expect(insert(shop.merchant.id, failed)).resolves.toMatchObject({ rowCount: 1 });
  });

  test("a review cannot point at a payment of another merchant", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const failed = await failedButPaid(shop);

    await expect(
      env.admin.query(
        "INSERT INTO payment_reviews (payment_id, merchant_id, reason) VALUES ($1, $2, 'failed_but_paid')",
        [failed, stranger.merchant.id],
      ),
    ).rejects.toMatchObject({ code: "23503" });
  });

  test("a note of spaces is refused by the table too", async () => {
    const { paymentId } = await reviewed();

    await expect(
      env.admin.query("UPDATE payment_reviews SET note = '   ' WHERE payment_id = $1", [paymentId]),
    ).rejects.toMatchObject({ code: "23514" });
  });

  test("a note with no acknowledgement, or the reverse, is refused by the table", async () => {
    const { paymentId } = await reviewed();

    await expect(
      env.admin.query("UPDATE payment_reviews SET acknowledged_at = now() WHERE payment_id = $1", [
        paymentId,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
  });
});
