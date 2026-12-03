import type pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { setMerchantScope, withTransaction } from "../../src/db/tenant.ts";
import {
  createEventsEnvironment,
  type EventsEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";
import { createPaidPayment, createPayment } from "./flows.ts";

// Threat model F11 (migration 0008): an outbox event exists only because a payment
// or a refund really changed. Neither service role may write the outbox itself, even
// inside its own merchant; the triggers, which run as the owner, are the only way in.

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

/** Tries to queue a made-up "payment.paid" as the role behind `pool`, inside the merchant. */
function forgeAs(pool: pg.Pool, paymentId: string): Promise<unknown> {
  return withTransaction(pool, async (client) => {
    await setMerchantScope(client, merchant.id);
    await client.query(
      `INSERT INTO outbox_events (merchant_id, event_type, aggregate_type, aggregate_id, payload)
       VALUES ($1, 'payment.paid', 'payment', $2, '{}'::jsonb)`,
      [merchant.id, paymentId],
    );
  });
}

async function eventsFor(paymentId: string): Promise<string[]> {
  const rows = await env.admin.query<{ event_type: string }>(
    "SELECT event_type FROM outbox_events WHERE aggregate_id = $1 ORDER BY id",
    [paymentId],
  );
  return rows.rows.map((row) => row.event_type);
}

describe("the outbox (F11)", () => {
  test("the API's role cannot queue an event, even about its own merchant", async () => {
    const payment = await createPayment(env, owner);

    await expect(forgeAs(env.appPool, payment.id)).rejects.toMatchObject({ code: "42501" });
    expect(await eventsFor(payment.id)).not.toContain("payment.paid");
  });

  test("the worker's role cannot either", async () => {
    const payment = await createPayment(env, owner);

    await expect(forgeAs(env.systemPool, payment.id)).rejects.toMatchObject({ code: "42501" });
  });

  test("a real change still queues its event, through the trigger", async () => {
    const payment = await createPaidPayment(env, owner);

    expect(await eventsFor(payment.id)).toEqual([
      "payment.created",
      "payment.open",
      "payment.paid",
    ]);
  });

  test("the trigger refuses to queue for a merchant the transaction is not confined to", async () => {
    const payment = await createPayment(env, owner);
    // The owner connection ignores row-level security, so only the trigger's own
    // check stands between it and an event for a merchant nobody selected.
    const attempt = env.admin.query(
      `INSERT INTO payment_events (payment_id, merchant_id, from_status, to_status, source)
       VALUES ($1, $2, 'open', 'expired', 'reconciliation')`,
      [payment.id, merchant.id],
    );

    await expect(attempt).rejects.toMatchObject({ code: "23514" });
  });
});

describe("a payment event that records no real change (F11, review)", () => {
  /** Inserts a payment event as the role behind `pool`, as the services' own code would. */
  function eventAs(pool: pg.Pool, paymentId: string, from: string | null, to: string) {
    return withTransaction(pool, async (client) => {
      await setMerchantScope(client, merchant.id);
      await client.query(
        `INSERT INTO payment_events (payment_id, merchant_id, from_status, to_status, source)
         VALUES ($1, $2, $3, $4, 'webhook')`,
        [paymentId, merchant.id, from, to],
      );
    });
  }

  test("'paid' for a payment that is still open is refused, and nothing is queued", async () => {
    const payment = await createPayment(env, owner);

    for (const pool of [env.appPool, env.systemPool]) {
      await expect(eventAs(pool, payment.id, "open", "paid")).rejects.toMatchObject({
        code: "23514",
      });
    }
    expect(await eventsFor(payment.id)).toEqual(["payment.created", "payment.open"]);
  });

  test("a repeat of the current status, or a step out of order, is refused", async () => {
    const payment = await createPaidPayment(env, owner);

    await expect(eventAs(env.appPool, payment.id, "open", "paid")).rejects.toMatchObject({
      code: "23514",
    });
    await expect(eventAs(env.systemPool, payment.id, "created", "paid")).rejects.toMatchObject({
      code: "23514",
    });
    expect(await eventsFor(payment.id)).toEqual([
      "payment.created",
      "payment.open",
      "payment.paid",
    ]);
  });
});
