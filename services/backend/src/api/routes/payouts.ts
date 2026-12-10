import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { assertRecentSecondFactor } from "../../auth/step-up.ts";
import { postPayoutPaid } from "../../payments/ledger.ts";
import { MAX_AMOUNT_MINOR } from "../../payments/money.ts";
import { HttpError } from "../../shared/errors.ts";
import { parseInput } from "../../shared/validation.ts";
import { withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";
import { idempotencyKey } from "../idempotency.ts";
import { createKeysetCursor } from "../keyset-cursor.ts";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_UNPROCESSABLE = 422;
const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const MAX_CURSOR_LENGTH = 255;

// Strict: `merchant_id`, `currency` or any other extra field is an error.
const createSchema = z.strictObject({
  amount_minor: z.number().int().min(1).max(MAX_AMOUNT_MINOR),
});

const listQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
});

const cursors = createKeysetCursor(z.uuid());

interface PayoutRow {
  id: string;
  amount_minor: number;
  currency: string;
  created_at: Date;
  cursor_time: string;
}

const COLUMNS = `id, amount_minor, currency, created_at,
                 to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS cursor_time`;

function toResponse(row: PayoutRow) {
  return {
    id: row.id,
    amount_minor: row.amount_minor,
    currency: row.currency,
    created_at: row.created_at.toISOString(),
  };
}

function keyReused(): HttpError {
  return new HttpError(
    HTTP_UNPROCESSABLE,
    "idempotency_key_reused",
    "This Idempotency-Key was already used with a different request",
  );
}

function isDatabaseError(error: unknown, code: string): error is Error & { constraint?: string } {
  return error instanceof Error && "code" in error && error.code === code;
}

interface Made {
  readonly payout: PayoutRow;
  readonly replay: boolean;
}

async function insertPayout(
  client: pg.PoolClient,
  merchantId: string,
  userId: string,
  key: string,
  amount: number,
): Promise<PayoutRow> {
  try {
    const inserted = await client.query<PayoutRow>(
      `INSERT INTO payouts (merchant_id, amount_minor, currency, idempotency_key, created_by)
       VALUES ($1, $2, 'EUR', $3, $4)
       RETURNING ${COLUMNS}`,
      [merchantId, amount, key, userId],
    );
    const payout = inserted.rows[0];
    if (payout === undefined) {
      throw new Error("payout missing after insert");
    }
    return payout;
  } catch (error) {
    // The same key from two requests at once: the second to arrive meets the unique key.
    if (isDatabaseError(error, UNIQUE_VIOLATION)) {
      throw keyReused();
    }
    // The database's own balance check (no constraint of its own: that one is a trigger's).
    if (isDatabaseError(error, CHECK_VIOLATION) && error.constraint === undefined) {
      throw new HttpError(
        HTTP_UNPROCESSABLE,
        "insufficient_balance",
        "The payout is more than the balance",
      );
    }
    throw error;
  }
}

/**
 * Simulated payouts (ADR 0044): the merchant's balance, paid out to nowhere in particular. A
 * payout is an owner's or an admin's to make, behind a recent second factor, and the database
 * decides whether it fits in the balance.
 */
export function registerPayoutRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.post("/payouts", async (request, reply) => {
    const key = idempotencyKey(request);
    const input = parseInput(createSchema, request.body);
    const made = await withMerchantContext(
      deps.pool,
      request,
      "payouts:create",
      async (context): Promise<Made> => {
        assertRecentSecondFactor(context.identity, deps.now(), deps.stepUpMaxAgeSeconds);
        // The merchant's payout lock (the one the database's balance check takes, which is held to
        // the end of the transaction) comes first, so a retry that arrives while the first request
        // is still running waits for it and then finds its payout, instead of racing it to the
        // unique key and being told its own request was a different one.
        await context.client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('payout:' || $1::text, 0))",
          [context.merchantId],
        );
        // The same key with the same request is the same payout, even when the balance has moved
        // since; with another amount it is a mistake.
        const known = await context.client.query<PayoutRow>(
          `SELECT ${COLUMNS} FROM payouts WHERE merchant_id = $1 AND idempotency_key = $2`,
          [context.merchantId, key],
        );
        const replayed = known.rows[0];
        if (replayed !== undefined) {
          if (replayed.amount_minor !== input.amount_minor) {
            throw keyReused();
          }
          return { payout: replayed, replay: true };
        }
        const payout = await insertPayout(
          context.client,
          context.merchantId,
          context.identity.userId,
          key,
          input.amount_minor,
        );
        await postPayoutPaid(context.client, {
          id: payout.id,
          merchant_id: context.merchantId,
          amount_minor: payout.amount_minor,
          currency: payout.currency,
        });
        // Written in the same transaction: there is no payout without its audit record.
        await context.client.query(
          `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, detail, trace_id)
           VALUES ($1, $2, 'payout.created', $3, $4, $5)`,
          [
            context.merchantId,
            context.identity.userId,
            payout.id,
            JSON.stringify({ amount_minor: payout.amount_minor }),
            context.traceId,
          ],
        );
        return { payout, replay: false };
      },
    );
    return reply.code(made.replay ? HTTP_OK : HTTP_CREATED).send({ data: toResponse(made.payout) });
  });

  app.get("/payouts", async (request) => {
    const query = parseInput(listQuerySchema, request.query);
    const after = cursors.decode(query.cursor);
    return withMerchantContext(deps.pool, request, "payouts:read", async (context) => {
      const result = await context.client.query<PayoutRow>(
        `SELECT ${COLUMNS} FROM payouts
         WHERE merchant_id = $1
           AND ($2::text IS NULL
                OR (created_at, id) < (($2::text || '+00')::timestamptz, $3::uuid))
         ORDER BY created_at DESC, id DESC
         LIMIT $4`,
        [context.merchantId, after?.[0] ?? null, after?.[1] ?? null, query.limit + 1],
      );
      const page = result.rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        data: page.map(toResponse),
        next_cursor:
          result.rows.length > query.limit && last !== undefined ? cursors.encode(last) : null,
      };
    });
  });
}
