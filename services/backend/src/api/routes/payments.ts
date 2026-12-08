import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  beginCreate,
  finishCreate,
  type ProviderOutcome,
  type StoredResponse,
} from "../../payments/create.ts";
import { ledgerEntriesOf } from "../../payments/ledger.ts";
import { CURRENCIES, MAX_AMOUNT_MINOR, MIN_AMOUNT_MINOR } from "../../payments/money.ts";
import {
  type ProviderPayment,
  ProviderRejectedError,
  ProviderUnavailableError,
} from "../../payments/provider.ts";
import {
  findPayment,
  PAYMENT_COLUMNS,
  type PaymentRow,
  toPaymentResponse,
} from "../../payments/records.ts";
import { PAYMENT_STATUSES } from "../../payments/state.ts";
import { applyProviderStatus } from "../../payments/sync.ts";
import { refundsOf, toRefundResponse } from "../../refunds/records.ts";
import { HttpError, notFound } from "../../shared/errors.ts";
import { describeError } from "../../shared/log-error.ts";
import { parseInput } from "../../shared/validation.ts";
import { withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";
import { idempotencyKey } from "../idempotency.ts";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const MAX_KEY_LENGTH = 255;
const HTTP_BAD_REQUEST = 400;
const HTTP_SERVICE_UNAVAILABLE = 503;

// Strict: `merchant_id`, `status` or any other extra field is an error.
const createSchema = z.strictObject({
  amount_minor: z.number().int().min(MIN_AMOUNT_MINOR).max(MAX_AMOUNT_MINOR),
  currency: z.enum(CURRENCIES),
  description: z.string().trim().min(1).max(MAX_KEY_LENGTH),
});

const paramsSchema = z.strictObject({ paymentId: z.uuid() });

const MAX_SEARCH_LENGTH = 100;

// "open,paid": each status at most once, and only ones that exist.
const statusFilterSchema = z
  .string()
  .transform((value) => value.split(","))
  .pipe(z.array(z.enum(PAYMENT_STATUSES)).min(1))
  .refine((statuses) => new Set(statuses).size === statuses.length, "a status is listed twice");

// The years a payment can have been made in: Postgres cannot store year 0000, and nobody
// filters by a year this system will not see. The shape (a real calendar day and hour) is
// the schema's own; Date.parse is no check of it, it rolls "Feb 30" over.
const FIRST_YEAR = 1970;
const LAST_YEAR = 2199;
const YEAR_DIGITS = 4;

// A moment with its time zone, so the same request means the same thing anywhere.
const momentSchema = z.iso.datetime({ offset: true }).refine((value) => {
  const year = Number(value.slice(0, YEAR_DIGITS));
  return year >= FIRST_YEAR && year <= LAST_YEAR;
}, "a year this system cannot have payments in");

// A control character (a NUL above all: Postgres refuses it in text) is no part of a search.
const LAST_CONTROL_CODE = 0x1f;
const DELETE_CODE = 0x7f;

function hasControlCharacter(text: string): boolean {
  return [...text].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code <= LAST_CONTROL_CODE || code === DELETE_CODE;
  });
}

const listQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  cursor: z.string().min(1).max(MAX_KEY_LENGTH).optional(),
  status: statusFilterSchema.optional(),
  q: z
    .string()
    .trim()
    .min(1)
    .max(MAX_SEARCH_LENGTH)
    .refine((text) => !hasControlCharacter(text), "a control character")
    .optional(),
  // Inclusive, and exclusive: a range [from, before), so adjacent ranges never share a payment.
  created_from: momentSchema.optional(),
  created_before: momentSchema.optional(),
});

/** Makes text safe to put inside a LIKE pattern: %, _ and \ stand for themselves. */
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, "\\$&");
}

// The position of the last row of a page: its creation time to the
// microsecond, as Postgres printed it, and its id. Opaque to clients.
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const cursorSchema = z.tuple([
  z
    .string()
    .regex(CURSOR_TIME)
    .refine((value) => !Number.isNaN(Date.parse(`${value}Z`))),
  z.uuid(),
]);

function decodeCursor(cursor: string | undefined): [string, string] | undefined {
  if (cursor === undefined) {
    return undefined;
  }
  try {
    const decoded: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    return cursorSchema.parse(decoded);
  } catch {
    throw new HttpError(HTTP_BAD_REQUEST, "validation_error", "Invalid request: cursor");
  }
}

function encodeCursor(row: { cursor_time: string; id: string }): string {
  return Buffer.from(JSON.stringify([row.cursor_time, row.id])).toString("base64url");
}

export function registerPaymentRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.post("/payments", async (request, reply) => {
    const key = idempotencyKey(request);
    const input = parseInput(createSchema, request.body);

    // Transaction 1: claim the key and write the payment locally.
    const begun = await withMerchantContext(deps.pool, request, "payments:write", (context) =>
      beginCreate(context.client, context.merchantId, key, input),
    );
    if (begun.kind === "replay") {
      return reply.code(begun.response.status).send(begun.response.body);
    }

    // Between the two transactions: the provider call. No database connection
    // is held while waiting for the provider's server.
    const { payment, lockToken } = begun;
    let outcome: ProviderOutcome;
    try {
      const accepted = await deps.provider.createPayment({
        // The same key on every retry, so the provider creates the payment at
        // most once. It only changes after a failure the provider would replay.
        idempotencyKey: `${payment.id}:${payment.provider_attempt}`,
        paymentId: payment.id,
        amountMinor: payment.amount_minor,
        currency: payment.currency,
        description: payment.description,
        redirectUrl: `${deps.publicWebUrl}/payments/${payment.id}`,
      });
      outcome = { kind: "accepted", payment: accepted };
    } catch (error) {
      if (error instanceof ProviderRejectedError) {
        outcome = { kind: "rejected" };
      } else if (error instanceof ProviderUnavailableError) {
        outcome = {
          kind: "unavailable",
          needsNewIdempotencyKey: error.needsNewIdempotencyKey,
        };
      } else {
        throw error;
      }
      request.log.warn(
        { payment_id: payment.id, outcome: outcome.kind },
        "provider did not create the payment",
      );
    }

    // Transaction 2: record the outcome and store the response for replays.
    // The provider may already hold the payment, so an unexpected failure here
    // (a dropped connection, say) is retried once before giving up.
    const finish = (): Promise<StoredResponse | undefined> =>
      withMerchantContext(deps.pool, request, "payments:write", (context) =>
        finishCreate(context.client, context.merchantId, key, lockToken, payment.id, outcome),
      );
    const response = await finish().catch((error: unknown) => {
      if (error instanceof HttpError) {
        throw error;
      }
      request.log.warn(
        { payment_id: payment.id, error: describeError(error) },
        "retrying the second transaction",
      );
      return finish();
    });
    if (response === undefined) {
      // The payment stays in 'created'. A retry with the same key continues it.
      throw new HttpError(
        HTTP_SERVICE_UNAVAILABLE,
        "provider_unavailable",
        "The payment provider is not answering; retry with the same Idempotency-Key",
      );
    }
    return reply.code(response.status).send(response.body);
  });

  app.get("/payments", async (request) => {
    const query = parseInput(listQuerySchema, request.query);
    const after = decodeCursor(query.cursor);
    return withMerchantContext(deps.pool, request, "payments:read", async (context) => {
      // Keyset pagination on (created_at, id): stable while new payments arrive,
      // and no OFFSET that gets slower with every page.
      const result = await context.client.query<PaymentRow & { cursor_time: string }>(
        `SELECT ${PAYMENT_COLUMNS},
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS cursor_time
         FROM payments
         WHERE ($1::text IS NULL
                OR (created_at, id) < (($1::text || '+00')::timestamptz, $2::uuid))
           AND ($4::text[] IS NULL OR status = ANY($4::text[]))
           AND ($5::timestamptz IS NULL OR created_at >= $5::timestamptz)
           AND ($6::timestamptz IS NULL OR created_at < $6::timestamptz)
           AND ($7::text IS NULL
                OR id::text ILIKE $7::text || '%'
                OR provider_payment_id ILIKE $7::text || '%'
                OR description ILIKE '%' || $7::text || '%')
         ORDER BY created_at DESC, id DESC
         LIMIT $3`,
        [
          after?.[0] ?? null,
          after?.[1] ?? null,
          query.limit + 1,
          query.status ?? null,
          query.created_from ?? null,
          query.created_before ?? null,
          query.q === undefined ? null : escapeLike(query.q),
        ],
      );
      const page = result.rows.slice(0, query.limit);
      const last = page.at(-1);
      const hasMore = result.rows.length > query.limit;
      return {
        data: page.map(toPaymentResponse),
        next_cursor: hasMore && last !== undefined ? encodeCursor(last) : null,
      };
    });
  });

  app.get("/payments/:paymentId", async (request) => {
    const params = parseInput(paramsSchema, request.params);
    return withMerchantContext(deps.pool, request, "payments:read", async (context) => {
      const payment = await findPayment(context.client, params.paymentId);
      if (payment === undefined) {
        throw notFound();
      }
      const events = await context.client.query(
        `SELECT from_status, to_status, source, occurred_at
         FROM payment_events WHERE payment_id = $1 ORDER BY id`,
        [payment.id],
      );
      const refunds = await refundsOf(context.client, payment.id);
      return {
        data: {
          ...toPaymentResponse(payment),
          // The payment stays `paid` when refunded; this is how much went back.
          refunded_minor: refunds
            .filter((refund) => refund.status === "succeeded")
            .reduce((total, refund) => total + refund.amount_minor, 0),
          events: events.rows,
          ledger_entries: await ledgerEntriesOf(context.client, payment.id),
          refunds: refunds.map(toRefundResponse),
        },
      };
    });
  });

  // Asks the provider for the current status and applies it. Webhooks and
  // reconciliation call the same logic; this route is the manual way to do it.
  app.post("/payments/:paymentId/refresh", async (request) => {
    const params = parseInput(paramsSchema, request.params);

    const known = await withMerchantContext(deps.pool, request, "payments:write", (context) =>
      findPayment(context.client, params.paymentId),
    );
    if (known === undefined) {
      throw notFound();
    }
    if (known.provider_payment_id === null) {
      return { data: toPaymentResponse(known) };
    }

    let reported: ProviderPayment;
    try {
      reported = await deps.provider.getPayment(known.provider_payment_id);
    } catch (error) {
      if (error instanceof ProviderUnavailableError || error instanceof ProviderRejectedError) {
        throw new HttpError(
          HTTP_SERVICE_UNAVAILABLE,
          "provider_unavailable",
          "The payment provider is not answering; try again",
        );
      }
      throw error;
    }

    const synced = await withMerchantContext(deps.pool, request, "payments:write", (context) =>
      applyProviderStatus(context.client, known.id, reported, "provider"),
    );
    return { data: toPaymentResponse(synced.payment) };
  });
}
