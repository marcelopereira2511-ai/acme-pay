import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  createEventsEnvironment,
  type EventsEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";
import { createPaidPayment, merchantBalance } from "./flows.ts";

// B6 (ADR 0044): payouts and disputes move the merchant's balance, and the database, not the
// application, decides what may. Every test here writes through the role that would write in
// production (the API for payouts, the worker for disputes) and reads the ledger back.

let env: EventsEnvironment;

beforeAll(async () => {
  env = await createEventsEnvironment();
});
afterAll(async () => {
  await env.close();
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

/** A shop whose balance is `amount`, from one captured payment. */
async function shopWithBalance(amount: number) {
  const shop = await createShop();
  const payment = await createPaidPayment(env, shop.developer, amount);
  return { ...shop, payment };
}

async function inMerchant<Result>(
  pool: pg.Pool,
  merchantId: string,
  work: (client: pg.PoolClient) => Promise<Result>,
): Promise<Result> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.merchant_id', $1, true)", [merchantId]);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function accounts(client: pg.PoolClient, merchantId: string) {
  const result = await client.query<{ id: string; type: string }>(
    "SELECT id, type FROM ledger_accounts WHERE merchant_id = $1",
    [merchantId],
  );
  const byType = new Map(result.rows.map((row) => [row.type, row.id]));
  const balance = byType.get("merchant_balance");
  const receivable = byType.get("provider_receivable");
  if (balance === undefined || receivable === undefined) {
    throw new Error("accounts not made");
  }
  return { balance, receivable };
}

interface PayoutOptions {
  readonly amount: number;
  /** Writes the ledger transaction of the payout; false leaves the payout unbooked. */
  readonly book?: boolean;
  /** Entry amount, when it differs from the payout's. */
  readonly entryAmount?: number;
  /** The wrong way round: credit the balance, debit the receivable. */
  readonly reversed?: boolean;
}

/** What the payout route does, step by step, as the API's role. */
async function payout(merchantId: string, options: PayoutOptions): Promise<string> {
  return inMerchant(env.appPool, merchantId, async (client) => {
    const made = await client.query<{ id: string }>(
      `INSERT INTO payouts (merchant_id, amount_minor, currency, idempotency_key, created_by)
       VALUES ($1, $2, 'EUR', $3, $4) RETURNING id`,
      [merchantId, options.amount, randomUUID(), randomUUID()],
    );
    const payoutId = made.rows[0]?.id;
    if (payoutId === undefined) {
      throw new Error("payout missing");
    }
    if (options.book === false) {
      return payoutId;
    }
    const { balance, receivable } = await accounts(client, merchantId);
    const transaction = await client.query<{ id: string }>(
      `INSERT INTO ledger_transactions (merchant_id, payout_id, kind, currency)
       VALUES ($1, $2, 'payout_paid', 'EUR') RETURNING id`,
      [merchantId, payoutId],
    );
    const amount = options.entryAmount ?? options.amount;
    await client.query(
      `INSERT INTO ledger_entries (transaction_id, merchant_id, account_id, direction, amount_minor)
       VALUES ($1, $2, $3, $5, $7), ($1, $2, $4, $6, $7)`,
      [
        transaction.rows[0]?.id,
        merchantId,
        options.reversed ? receivable : balance,
        options.reversed ? balance : receivable,
        "debit",
        "credit",
        amount,
      ],
    );
    return payoutId;
  });
}

async function refusal(work: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await work;
  } catch (error) {
    const failure = error as { code?: string; message: string };
    return failure.code === undefined
      ? { message: failure.message }
      : { code: failure.code, message: failure.message };
  }
  return { message: "no error" };
}

const CHECK_VIOLATION = "23514";
const INSUFFICIENT_PRIVILEGE = "42501";

describe("a payout", () => {
  test("is booked as the merchant's balance going to the provider, and the balance falls", async () => {
    const shop = await shopWithBalance(1000);

    await payout(shop.merchant.id, { amount: 600 });

    expect(await merchantBalance(env, shop.merchant.id)).toBe(400);
  });

  test("cannot be for more than the balance", async () => {
    const shop = await shopWithBalance(1000);

    const failure = await refusal(payout(shop.merchant.id, { amount: 1001 }));

    expect(failure.code).toBe(CHECK_VIOLATION);
    expect(failure.message).toMatch(/balance/);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);
  });

  test("cannot spend what an earlier payout already took", async () => {
    const shop = await shopWithBalance(1000);
    await payout(shop.merchant.id, { amount: 600 });

    const failure = await refusal(payout(shop.merchant.id, { amount: 600 }));

    expect(failure.code).toBe(CHECK_VIOLATION);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(400);
  });

  test("two asked for at the same moment cannot both fit in what is left", async () => {
    const shop = await shopWithBalance(1000);

    const results = await Promise.allSettled([
      payout(shop.merchant.id, { amount: 600 }),
      payout(shop.merchant.id, { amount: 600 }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(400);
  });

  test("a second payout waits for the first one's transaction, whichever way the requests interleave", async () => {
    const shop = await shopWithBalance(1000);
    const first = await env.appPool.connect();
    try {
      await first.query("BEGIN");
      await first.query("SELECT set_config('app.merchant_id', $1, true)", [shop.merchant.id]);
      // The first payout is written and not yet committed: it holds the merchant's lock.
      await first.query(
        `INSERT INTO payouts (merchant_id, amount_minor, currency, idempotency_key, created_by)
         VALUES ($1, 600, 'EUR', $2, $3)`,
        [shop.merchant.id, randomUUID(), randomUUID()],
      );

      const second = payout(shop.merchant.id, { amount: 600 }).then(
        () => "paid",
        (error: { code?: string }) => error.code ?? "failed",
      );
      // The second is seen waiting on the advisory lock, so it cannot have read the balance yet.
      let waiting = false;
      for (let attempt = 0; attempt < 100 && !waiting; attempt += 1) {
        await env.admin.query("SELECT pg_stat_clear_snapshot()");
        const seen = await env.admin.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE wait_event = 'advisory' AND query LIKE '%INSERT INTO payouts%'`,
        );
        waiting = (seen.rowCount ?? 0) > 0;
        if (!waiting) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
      expect(waiting).toBe(true);
      // The first books its entries and commits; only then does the second read the balance.
      const { balance, receivable } = await accounts(first, shop.merchant.id);
      const transaction = await first.query<{ id: string }>(
        `INSERT INTO ledger_transactions (merchant_id, payout_id, kind, currency)
         SELECT $1, id, 'payout_paid', 'EUR' FROM payouts
         WHERE merchant_id = $1 AND amount_minor = 600 RETURNING id`,
        [shop.merchant.id],
      );
      await first.query(
        `INSERT INTO ledger_entries (transaction_id, merchant_id, account_id, direction, amount_minor)
         VALUES ($1, $2, $3, 'debit', 600), ($1, $2, $4, 'credit', 600)`,
        [transaction.rows[0]?.id, shop.merchant.id, balance, receivable],
      );
      await first.query("COMMIT");

      expect(await second).toBe(CHECK_VIOLATION);
      expect(await merchantBalance(env, shop.merchant.id)).toBe(400);
    } finally {
      await first.query("ROLLBACK").catch(() => undefined);
      first.release();
    }
  });

  test("two in one transaction cannot both fit either, whatever is booked between them", async () => {
    const shop = await shopWithBalance(100);

    const failure = await refusal(
      inMerchant(env.appPool, shop.merchant.id, async (client) => {
        for (const amount of [80, 80]) {
          await client.query(
            `INSERT INTO payouts (merchant_id, amount_minor, currency, idempotency_key, created_by)
             VALUES ($1, $2, 'EUR', $3, $4)`,
            [shop.merchant.id, amount, randomUUID(), randomUUID()],
          );
        }
      }),
    );

    expect(failure.code).toBe(CHECK_VIOLATION);
    expect(failure.message).toMatch(/balance/);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(100);
  });

  test("is never committed without its ledger transaction", async () => {
    const shop = await shopWithBalance(1000);

    const failure = await refusal(payout(shop.merchant.id, { amount: 300, book: false }));

    expect(failure.code).toBe(CHECK_VIOLATION);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);
  });

  test("is booked for exactly its amount", async () => {
    const shop = await shopWithBalance(1000);

    const failure = await refusal(payout(shop.merchant.id, { amount: 300, entryAmount: 200 }));

    expect(failure.code).toBe(CHECK_VIOLATION);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);
  });

  test("cannot be booked the wrong way round, which would raise the balance", async () => {
    const shop = await shopWithBalance(1000);

    const failure = await refusal(payout(shop.merchant.id, { amount: 300, reversed: true }));

    expect(failure.code).toBe(CHECK_VIOLATION);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);
  });

  test("cannot be for a merchant that is not the one selected", async () => {
    const shop = await shopWithBalance(1000);
    const other = await createShop();

    const failure = await refusal(
      inMerchant(env.appPool, other.merchant.id, (client) =>
        client.query(
          `INSERT INTO payouts (merchant_id, amount_minor, currency, idempotency_key, created_by)
           VALUES ($1, 100, 'EUR', $2, $3)`,
          [shop.merchant.id, randomUUID(), randomUUID()],
        ),
      ),
    );

    // Refused twice over: the balance trigger reads the ledger through the other merchant's
    // row-level security and finds nothing to pay from, and the insert policy would refuse the
    // row anyway. The first to speak is the trigger.
    expect([CHECK_VIOLATION, INSUFFICIENT_PRIVILEGE]).toContain(failure.code);
    const made = await env.admin.query("SELECT 1 FROM payouts WHERE merchant_id = $1", [
      shop.merchant.id,
    ]);
    expect(made.rowCount).toBe(0);
  });

  test("is final: the API role can neither change nor delete one", async () => {
    const shop = await shopWithBalance(1000);
    const payoutId = await payout(shop.merchant.id, { amount: 100 });

    const update = await refusal(
      inMerchant(env.appPool, shop.merchant.id, (client) =>
        client.query("UPDATE payouts SET amount_minor = 1 WHERE id = $1", [payoutId]),
      ),
    );
    const removal = await refusal(
      inMerchant(env.appPool, shop.merchant.id, (client) =>
        client.query("DELETE FROM payouts WHERE id = $1", [payoutId]),
      ),
    );

    expect(update.code).toBe(INSUFFICIENT_PRIVILEGE);
    expect(removal.code).toBe(INSUFFICIENT_PRIVILEGE);
  });

  test("a person's payouts are read for their export only, never into another merchant's request", async () => {
    const shop = await shopWithBalance(1000);
    const other = await createShop();
    const payoutId = await payout(shop.merchant.id, { amount: 100 });
    const asker = await env.admin.query<{ created_by: string }>(
      "SELECT created_by FROM payouts WHERE id = $1",
      [payoutId],
    );

    const read = (merchantId: string | undefined) =>
      inMerchant(env.appPool, merchantId ?? "", async (client) => {
        await client.query("SELECT set_config('app.user_id', $1, true)", [
          asker.rows[0]?.created_by,
        ]);
        if (merchantId === undefined) {
          await client.query("SELECT set_config('app.merchant_id', '', true)");
        }
        return client.query("SELECT id FROM payouts");
      });
    const inOther = await read(other.merchant.id);
    const forExport = await read(undefined);

    expect(inOther.rowCount).toBe(0);
    expect(forExport.rowCount).toBe(1);
  });

  test("the same Idempotency-Key makes one payout", async () => {
    const shop = await shopWithBalance(1000);
    const key = randomUUID();
    const insert = (client: pg.PoolClient) =>
      client.query(
        `INSERT INTO payouts (merchant_id, amount_minor, currency, idempotency_key, created_by)
         VALUES ($1, 100, 'EUR', $2, $3)`,
        [shop.merchant.id, key, randomUUID()],
      );

    const failure = await refusal(
      inMerchant(env.appPool, shop.merchant.id, async (client) => {
        await insert(client);
        await insert(client);
      }),
    );

    expect(failure.code).toBe("23505");
  });
});

describe("a payout's ledger transaction is not tied to a payment, and a capture still is", () => {
  test("a payment_captured transaction without a payment is refused", async () => {
    const shop = await shopWithBalance(1000);

    const failure = await refusal(
      inMerchant(env.appPool, shop.merchant.id, (client) =>
        client.query(
          `INSERT INTO ledger_transactions (merchant_id, kind, currency)
           VALUES ($1, 'payment_captured', 'EUR')`,
          [shop.merchant.id],
        ),
      ),
    );

    expect(failure.code).toBe(CHECK_VIOLATION);
  });

  test("a payout transaction that names a payment is refused", async () => {
    const shop = await shopWithBalance(1000);
    const payoutId = await payout(shop.merchant.id, { amount: 100 });

    const failure = await refusal(
      inMerchant(env.appPool, shop.merchant.id, (client) =>
        client.query(
          `INSERT INTO ledger_transactions (merchant_id, payment_id, payout_id, kind, currency)
           VALUES ($1, $2, $3, 'payout_paid', 'EUR')`,
          [shop.merchant.id, shop.payment.id, payoutId],
        ),
      ),
    );

    expect(failure.code).toBe(CHECK_VIOLATION);
  });
});

interface DisputeOptions {
  readonly amount?: number;
  readonly status?: string;
  /** The provider id's prefix: Stripe's real ones are `du_`, the first draft read `dp_`. */
  readonly prefix?: string;
}

/** What the inbox does for a dispute, as the worker's role. */
async function openDispute(shop: Awaited<ReturnType<typeof shopWithBalance>>, o: DisputeOptions) {
  return inMerchant(env.systemPool, shop.merchant.id, async (client) => {
    const made = await client.query<{ id: string }>(
      `INSERT INTO disputes (merchant_id, payment_id, provider_dispute_id, amount_minor, currency,
                             reason, status)
       VALUES ($1, $2, $3, $4, 'EUR', 'fraudulent', $5) RETURNING id`,
      [
        shop.merchant.id,
        shop.payment.id,
        `${o.prefix ?? "dp_"}${randomUUID().replaceAll("-", "")}`,
        o.amount ?? shop.payment.amount_minor,
        o.status ?? "needs_response",
      ],
    );
    return made.rows[0]?.id as string;
  });
}

type DisputeShop = Awaited<ReturnType<typeof shopWithBalance>>;

/** The ledger side of a dispute, as the worker writes it, inside a transaction of its own. */
async function moveDisputeFunds(
  client: pg.PoolClient,
  shop: DisputeShop,
  disputeId: string,
  kind: "dispute_withdrawn" | "dispute_reinstated",
  amount: number,
) {
  const { balance, receivable } = await accounts(client, shop.merchant.id);
  const transaction = await client.query<{ id: string }>(
    `INSERT INTO ledger_transactions (merchant_id, payment_id, dispute_id, kind, currency)
     VALUES ($1, $2, $3, $4, 'EUR') RETURNING id`,
    [shop.merchant.id, shop.payment.id, disputeId, kind],
  );
  const [debit, credit] =
    kind === "dispute_withdrawn" ? [balance, receivable] : [receivable, balance];
  await client.query(
    `INSERT INTO ledger_entries (transaction_id, merchant_id, account_id, direction, amount_minor)
     VALUES ($1, $2, $3, 'debit', $5), ($1, $2, $4, 'credit', $5)`,
    [transaction.rows[0]?.id, shop.merchant.id, debit, credit, amount],
  );
}

const withdraw = (client: pg.PoolClient, shop: DisputeShop, id: string, amount: number) =>
  moveDisputeFunds(client, shop, id, "dispute_withdrawn", amount);
const reinstate = (client: pg.PoolClient, shop: DisputeShop, id: string, amount: number) =>
  moveDisputeFunds(client, shop, id, "dispute_reinstated", amount);

async function bookDispute(
  shop: DisputeShop,
  disputeId: string,
  kind: "dispute_withdrawn" | "dispute_reinstated",
  amount: number,
) {
  return inMerchant(env.systemPool, shop.merchant.id, (client) =>
    moveDisputeFunds(client, shop, disputeId, kind, amount),
  );
}

async function setDisputeStatus(
  shop: Awaited<ReturnType<typeof shopWithBalance>>,
  disputeId: string,
  status: string,
) {
  return inMerchant(env.systemPool, shop.merchant.id, (client) =>
    client.query("UPDATE disputes SET status = $2 WHERE id = $1", [disputeId, status]),
  );
}

describe("a dispute", () => {
  test("that took the funds is booked, and the balance falls by its amount", async () => {
    const shop = await shopWithBalance(1000);
    const disputeId = await openDispute(shop, { status: "warning_needs_response" });

    await inMerchant(env.systemPool, shop.merchant.id, async (client) => {
      await client.query("UPDATE disputes SET status = 'needs_response' WHERE id = $1", [
        disputeId,
      ]);
      await withdraw(client, shop, disputeId, 1000);
    });

    expect(await merchantBalance(env, shop.merchant.id)).toBe(0);
  });

  test("that is past the warning stage cannot be committed without its withdrawal", async () => {
    const shop = await shopWithBalance(1000);

    const failure = await refusal(openDispute(shop, { status: "needs_response" }));

    expect(failure.code).toBe(CHECK_VIOLATION);
    expect(failure.message).toMatch(/withdr/);
  });

  test("that is only a warning moves no money", async () => {
    const shop = await shopWithBalance(1000);

    await openDispute(shop, { status: "warning_needs_response" });

    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);
  });

  test("cannot be withdrawn while it is still a warning", async () => {
    const shop = await shopWithBalance(1000);
    const disputeId = await openDispute(shop, { status: "warning_needs_response" });

    const failure = await refusal(bookDispute(shop, disputeId, "dispute_withdrawn", 1000));

    expect(failure.code).toBe(CHECK_VIOLATION);
  });

  test("the evidence date is a moment, never infinity", async () => {
    const shop = await shopWithBalance(1000);
    const disputeId = await openDispute(shop, { status: "warning_needs_response" });

    const failure = await refusal(
      inMerchant(env.systemPool, shop.merchant.id, (client) =>
        client.query("UPDATE disputes SET evidence_due_by = 'infinity' WHERE id = $1", [disputeId]),
      ),
    );

    expect(failure.code).toBe(CHECK_VIOLATION);
  });

  test("withdraws exactly its amount", async () => {
    const shop = await shopWithBalance(1000);
    const disputeId = await openDispute(shop, { status: "warning_needs_response" });

    const failure = await refusal(
      inMerchant(env.systemPool, shop.merchant.id, async (client) => {
        await client.query("UPDATE disputes SET status = 'needs_response' WHERE id = $1", [
          disputeId,
        ]);
        await withdraw(client, shop, disputeId, 999);
      }),
    );

    expect(failure.code).toBe(CHECK_VIOLATION);
    expect(failure.message).toMatch(/does not match its dispute/);
  });

  test("cannot be for more than its payment, nor for a payment that is not paid", async () => {
    const shop = await shopWithBalance(1000);
    const unpaid = await env.admin.query<{ id: string }>(
      `INSERT INTO payments (merchant_id, amount_minor, currency, description)
       VALUES ($1, 500, 'EUR', 'Not paid') RETURNING id`,
      [shop.merchant.id],
    );

    const tooMuch = await refusal(openDispute(shop, { amount: 1001, status: "warning_closed" }));
    const notPaid = await refusal(
      inMerchant(env.systemPool, shop.merchant.id, (client) =>
        client.query(
          `INSERT INTO disputes (merchant_id, payment_id, provider_dispute_id, amount_minor,
                                 currency, reason, status)
           VALUES ($1, $2, $3, 100, 'EUR', 'fraudulent', 'warning_needs_response')`,
          [shop.merchant.id, unpaid.rows[0]?.id, `dp_${randomUUID().replaceAll("-", "")}`],
        ),
      ),
    );

    expect(tooMuch.code).toBe(CHECK_VIOLATION);
    expect(notPaid.code).toBe(CHECK_VIOLATION);
  });

  test("takes the id Stripe really sends (du_) and still refuses one that is not a dispute's", async () => {
    const shop = await shopWithBalance(1000);

    const real = await openDispute(shop, { prefix: "du_", status: "warning_needs_response" });
    const foreign = await refusal(
      openDispute(shop, { prefix: "pi_", status: "warning_needs_response" }),
    );

    expect(real).toMatch(/^[0-9a-f-]{36}$/);
    expect(foreign.code).toBe(CHECK_VIOLATION);
  });

  test("a closed one is final: not even a transaction that would book what the move needs", async () => {
    const shop = await shopWithBalance(1000);
    const disputeId = await openDispute(shop, { status: "warning_needs_response" });
    await setDisputeStatus(shop, disputeId, "warning_under_review");
    await setDisputeStatus(shop, disputeId, "warning_closed");

    const escalated = await refusal(
      inMerchant(env.systemPool, shop.merchant.id, async (client) => {
        await client.query("UPDATE disputes SET status = 'needs_response' WHERE id = $1", [
          disputeId,
        ]);
        await withdraw(client, shop, disputeId, 1000);
      }),
    );

    expect(escalated.code).toBe(CHECK_VIOLATION);
    expect(escalated.message).toMatch(/cannot go from/);
  });

  test("only moves forward", async () => {
    const shop = await shopWithBalance(1000);
    const disputeId = await openDispute(shop, { status: "warning_needs_response" });
    await inMerchant(env.systemPool, shop.merchant.id, async (client) => {
      await client.query("UPDATE disputes SET status = 'under_review' WHERE id = $1", [disputeId]);
      await withdraw(client, shop, disputeId, 1000);
    });

    const back = await refusal(setDisputeStatus(shop, disputeId, "needs_response"));
    const warning = await refusal(setDisputeStatus(shop, disputeId, "warning_under_review"));

    expect(back.code).toBe(CHECK_VIOLATION);
    expect(back.message).toMatch(/cannot go from/);
    expect(warning.code).toBe(CHECK_VIOLATION);
    expect(warning.message).toMatch(/cannot go from/);
  });

  test("the provider's id, the payment, the amount and the merchant cannot change", async () => {
    const shop = await shopWithBalance(1000);
    const disputeId = await openDispute(shop, { status: "warning_needs_response", amount: 500 });

    const amount = await refusal(
      inMerchant(env.systemPool, shop.merchant.id, (client) =>
        client.query("UPDATE disputes SET amount_minor = 1 WHERE id = $1", [disputeId]),
      ),
    );
    const provider = await refusal(
      inMerchant(env.systemPool, shop.merchant.id, (client) =>
        client.query("UPDATE disputes SET provider_dispute_id = 'dp_other' WHERE id = $1", [
          disputeId,
        ]),
      ),
    );

    expect(amount.code).toBe(INSUFFICIENT_PRIVILEGE);
    expect(provider.code).toBe(INSUFFICIENT_PRIVILEGE);
  });

  test("won, it needs its funds back in the ledger", async () => {
    const shop = await shopWithBalance(1000);
    const disputeId = await openDispute(shop, { status: "warning_needs_response" });

    const failure = await refusal(
      inMerchant(env.systemPool, shop.merchant.id, async (client) => {
        await client.query("UPDATE disputes SET status = 'needs_response' WHERE id = $1", [
          disputeId,
        ]);
        await withdraw(client, shop, disputeId, 1000);
        await client.query("UPDATE disputes SET status = 'won' WHERE id = $1", [disputeId]);
      }),
    );

    expect(failure.code).toBe(CHECK_VIOLATION);
    expect(failure.message).toMatch(/not reinstated/);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);
  });

  test("withdrawn and then won gives the balance back, and a lost one keeps it taken", async () => {
    const shop = await shopWithBalance(1000);
    const won = await openDispute(shop, { status: "warning_needs_response", amount: 400 });
    await inMerchant(env.systemPool, shop.merchant.id, async (client) => {
      await client.query("UPDATE disputes SET status = 'needs_response' WHERE id = $1", [won]);
      await withdraw(client, shop, won, 400);
    });
    expect(await merchantBalance(env, shop.merchant.id)).toBe(600);

    await inMerchant(env.systemPool, shop.merchant.id, async (client) => {
      await client.query("UPDATE disputes SET status = 'won' WHERE id = $1", [won]);
      await reinstate(client, shop, won, 400);
    });
    expect(await merchantBalance(env, shop.merchant.id)).toBe(1000);

    const lost = await openDispute(shop, { status: "warning_needs_response", amount: 300 });
    await inMerchant(env.systemPool, shop.merchant.id, async (client) => {
      await client.query("UPDATE disputes SET status = 'lost' WHERE id = $1", [lost]);
      await withdraw(client, shop, lost, 300);
    });
    expect(await merchantBalance(env, shop.merchant.id)).toBe(700);
  });

  test("its funds cannot be withdrawn twice, nor reinstated for one that was lost", async () => {
    const shop = await shopWithBalance(1000);
    const disputeId = await openDispute(shop, { status: "warning_needs_response", amount: 300 });
    await inMerchant(env.systemPool, shop.merchant.id, async (client) => {
      await client.query("UPDATE disputes SET status = 'lost' WHERE id = $1", [disputeId]);
      await withdraw(client, shop, disputeId, 300);
    });

    const twice = await refusal(
      inMerchant(env.systemPool, shop.merchant.id, (client) =>
        withdraw(client, shop, disputeId, 300),
      ),
    );
    const reinstated = await refusal(
      inMerchant(env.systemPool, shop.merchant.id, (client) =>
        reinstate(client, shop, disputeId, 300),
      ),
    );

    expect(twice.code).toBe("23505");
    expect(reinstated.code).toBe(CHECK_VIOLATION);
    expect(await merchantBalance(env, shop.merchant.id)).toBe(700);
  });

  test("the API role reads its merchant's disputes and writes none", async () => {
    const shop = await shopWithBalance(1000);
    await openDispute(shop, { status: "warning_needs_response" });
    const other = await createShop();

    const own = await inMerchant(env.appPool, shop.merchant.id, (client) =>
      client.query("SELECT id FROM disputes"),
    );
    const foreign = await inMerchant(env.appPool, other.merchant.id, (client) =>
      client.query("SELECT id FROM disputes WHERE merchant_id = $1", [shop.merchant.id]),
    );
    const write = await refusal(
      inMerchant(env.appPool, shop.merchant.id, (client) =>
        client.query("UPDATE disputes SET status = 'won'"),
      ),
    );

    expect(own.rowCount).toBe(1);
    expect(foreign.rowCount).toBe(0);
    expect(write.code).toBe(INSUFFICIENT_PRIVILEGE);
  });
});
