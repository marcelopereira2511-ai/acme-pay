import type pg from "pg";
import type { ProviderRefund, RefundReason } from "../payments/provider.ts";
import { HttpError, notFound } from "../shared/errors.ts";
import { REFUND_RETRY_WINDOW_SECONDS } from "../shared/service-config.ts";
import { findRefund, REFUND_COLUMNS, type RefundRow } from "./records.ts";
import { applyRefundStatus, markRefundFailed } from "./sync.ts";

/**
 * For how long after a refund was written a retry with the same key may call
 * the provider again. Reconciliation leaves a `created` refund alone until
 * this window, plus the worst-case provider call the retry can make, has
 * passed; the worker refuses a configuration where the two could overlap
 * (minSafeRefundReconcileSeconds), so they never act on one refund at once.
 */
export const RETRY_WINDOW_SECONDS = REFUND_RETRY_WINDOW_SECONDS;

const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;
// Postgres SQLSTATE for a unique-constraint violation.
const UNIQUE_VIOLATION = "23505";

export interface CreateRefundInput {
  readonly amount_minor: number;
  readonly reason?: RefundReason | undefined;
}

export interface RefundActor {
  readonly merchantId: string;
  readonly userId: string;
  readonly traceId: string;
}

/**
 * Either the refund already has its answer (the key was used before) or the
 * caller must now ask the provider for the refund given here.
 */
export type BeginRefundResult =
  | { readonly kind: "replay"; readonly refund: RefundRow }
  | { readonly kind: "proceed"; readonly refund: RefundRow; readonly providerPaymentId: string };

/** What the provider said about the refund, or that it could not be reached. */
export type RefundOutcome =
  | { readonly kind: "accepted"; readonly refund: ProviderRefund }
  | { readonly kind: "rejected" }
  | { readonly kind: "unavailable" };

interface LockedPayment {
  status: string;
  amount_minor: number;
  currency: string;
  provider_payment_id: string | null;
}

interface KeyedRefund extends RefundRow {
  can_retry: boolean;
}

function keyReused(): HttpError {
  return new HttpError(
    HTTP_UNPROCESSABLE,
    "idempotency_key_reused",
    "This Idempotency-Key was already used with a different request",
  );
}

/**
 * First half of a refund, in one transaction: write it locally, before the
 * provider is called. From this moment its amount is reserved against the
 * payment, so two refunds asked for at once cannot both fit in what is left.
 *
 * The payment row is locked for the whole transaction. Every refund of a
 * payment therefore passes through here one at a time, and the database
 * trigger repeats the amount check for any other path.
 */
export async function beginRefund(
  client: pg.PoolClient,
  actor: RefundActor,
  key: string,
  paymentId: string,
  input: CreateRefundInput,
): Promise<BeginRefundResult> {
  const locked = await client.query<LockedPayment>(
    `SELECT status, amount_minor, currency, provider_payment_id
     FROM payments WHERE id = $1 FOR UPDATE`,
    [paymentId],
  );
  const payment = locked.rows[0];
  if (payment === undefined) {
    throw notFound();
  }

  const reason = input.reason ?? null;
  const existing = await client.query<KeyedRefund>(
    `SELECT ${REFUND_COLUMNS},
            created_at > now() - make_interval(secs => $3) AS can_retry
     FROM refunds WHERE merchant_id = $1 AND idempotency_key = $2`,
    [actor.merchantId, key, RETRY_WINDOW_SECONDS],
  );
  const known = existing.rows[0];
  if (known !== undefined) {
    if (
      known.payment_id !== paymentId ||
      known.amount_minor !== input.amount_minor ||
      known.reason !== reason
    ) {
      throw keyReused();
    }
    // A refund the provider has not confirmed may be asked for again, with
    // the same provider idempotency key, for a short while. After that
    // reconciliation settles it and the caller is shown where it stands.
    if (known.status === "created" && known.can_retry && payment.provider_payment_id !== null) {
      return { kind: "proceed", refund: known, providerPaymentId: payment.provider_payment_id };
    }
    return { kind: "replay", refund: known };
  }

  if (payment.status !== "paid" || payment.provider_payment_id === null) {
    throw new HttpError(
      HTTP_CONFLICT,
      "payment_not_refundable",
      "Only a paid payment can be refunded",
    );
  }
  const reserved = await client.query<{ total: number }>(
    `SELECT coalesce(sum(amount_minor), 0)::int AS total
     FROM refunds WHERE payment_id = $1 AND status <> 'failed'`,
    [paymentId],
  );
  const alreadyReserved = reserved.rows[0]?.total ?? 0;
  if (alreadyReserved + input.amount_minor > payment.amount_minor) {
    throw new HttpError(
      HTTP_UNPROCESSABLE,
      "refund_exceeds_payment",
      "The refund is larger than what is left of the payment",
    );
  }

  // Two requests with one key for different payments lock different payment
  // rows, so neither sees the other's row above; the second to commit hits the
  // unique key here. That is the same key with a different request: a reuse.
  const inserted = await client
    .query<RefundRow>(
      `INSERT INTO refunds (merchant_id, payment_id, amount_minor, currency, reason,
                            idempotency_key, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${REFUND_COLUMNS}`,
      [
        actor.merchantId,
        paymentId,
        input.amount_minor,
        payment.currency,
        reason,
        key,
        actor.userId,
      ],
    )
    .catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === UNIQUE_VIOLATION) {
        throw keyReused();
      }
      throw error;
    });
  const refund = inserted.rows[0];
  if (refund === undefined) {
    throw new Error("refund missing after insert");
  }
  // Written in the same transaction: there is no refund without its audit record.
  await client.query(
    `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, detail, trace_id)
     VALUES ($1, $2, 'refund.requested', $3, $4, $5)`,
    [
      actor.merchantId,
      actor.userId,
      refund.id,
      JSON.stringify({ payment_id: paymentId, amount_minor: input.amount_minor, reason }),
      actor.traceId,
    ],
  );
  return { kind: "proceed", refund, providerPaymentId: payment.provider_payment_id };
}

/**
 * Second half, after the provider answered. When it could not be reached
 * nothing is written: the refund stays `created`, a retry with the same key
 * asks again, and reconciliation settles it if nobody retries.
 *
 * Always returns the refund as it is in the database after this transaction,
 * never what this request assumed: a provider notification or a concurrent
 * retry may have moved it first.
 */
export async function finishRefund(
  client: pg.PoolClient,
  refundId: string,
  outcome: RefundOutcome,
): Promise<RefundRow> {
  if (outcome.kind === "accepted") {
    return (await applyRefundStatus(client, refundId, outcome.refund)).refund;
  }
  if (outcome.kind === "rejected") {
    return (await markRefundFailed(client, refundId)).refund;
  }
  const refund = await findRefund(client, refundId);
  if (refund === undefined) {
    throw notFound();
  }
  return refund;
}
