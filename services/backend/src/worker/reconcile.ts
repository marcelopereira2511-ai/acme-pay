import type pg from "pg";
import { setMerchantScope, withTransaction } from "../db/tenant.ts";
import { type PaymentProvider, ProviderUnavailableError } from "../payments/provider.ts";
import { PAYMENT_COLUMNS, type PaymentRow, recordStatusChange } from "../payments/records.ts";
import { applyProviderStatus } from "../payments/sync.ts";
import { applyRefundStatus, markRefundFailed } from "../refunds/sync.ts";
import { ALERT_MESSAGES } from "../shared/alert-messages.ts";
import { describeError } from "../shared/log-error.ts";

export interface ReconcileOptions {
  /** Most rows looked at per kind of check in one run. */
  readonly limit: number;
  /** An unfinished payment is asked about once it has not changed for this long. */
  readonly paymentStaleSeconds: number;
  /**
   * A payment still `created` after this long was never confirmed by the
   * provider and never will be. It must be longer than the provider keeps a
   * checkout page open (30 minutes), so that a page which was created without
   * our knowing has lapsed unpaid by then.
   */
  readonly orphanAfterSeconds: number;
  /**
   * A refund still `created` after this long is taken over from the API. The
   * worker config refuses a value below minSafeRefundReconcileSeconds (the
   * retry window plus the worst-case provider call a retry can make), so by
   * the time reconciliation looks, the API is no longer working on it.
   */
  readonly refundAfterSeconds: number;
  /**
   * How long after a payment failed asynchronously it is still compared with
   * the provider. A failure taken from a notification cannot be confirmed (the
   * provider's session never says "failed"), so a payment the provider is paid
   * for after all is looked for here (H8). Defaults to a week, longer than a
   * settle-later payment method takes to settle.
   */
  readonly asyncFailureLookbackSeconds?: number;
}

const DEFAULT_ASYNC_FAILURE_LOOKBACK_SECONDS = 7 * 86_400;

/**
 * The rows of a check, taken in turns across merchants: every merchant's
 * oldest row first, then every merchant's second, and so on. One merchant with
 * thousands of stale rows can then no longer fill a run and delay everybody
 * else's (threat model F16). `rows` is the query, `age` its oldest-first order.
 */
function inTurns(rows: string, age: string): string {
  return `SELECT * FROM (
       SELECT ranked.*, row_number() OVER (PARTITION BY ranked.merchant_id ORDER BY ${age}) AS turn
       FROM (${rows}) AS ranked
     ) AS turns
     ORDER BY turn, ${age}`;
}

export interface ReconcileSummary {
  payments_checked: number;
  payments_changed: number;
  /** Payments the provider never confirmed, now marked failed. */
  orphans_failed: number;
  /** Payments that failed here asynchronously and were compared with the provider again. */
  failures_rechecked: number;
  /**
   * Of those, payments the provider says were paid: money received and not
   * booked. Never changed automatically (a failed payment is final in the
   * database); each one is logged for a person to look at.
   */
  failed_but_paid: number;
  refunds_checked: number;
  refunds_changed: number;
  /** Rows that could not be checked this run. They are picked up again next run. */
  errors: number;
}

export type ReconcileLog = (detail: Record<string, unknown>, message: string) => void;

interface Scoped {
  id: string;
  merchant_id: string;
}

/** A transaction as the system role, confined to one merchant for its writes. */
async function inMerchant<Result>(
  pool: pg.Pool,
  merchantId: string,
  work: (client: pg.PoolClient) => Promise<Result>,
): Promise<Result> {
  return withTransaction(pool, async (client) => {
    await setMerchantScope(client, merchantId);
    return work(client);
  });
}

/**
 * Open and pending payments that have been quiet for a while: ask the
 * provider where they stand. This is what repairs a lost notification.
 */
async function checkPayments(
  pool: pg.Pool,
  provider: PaymentProvider,
  options: ReconcileOptions,
  summary: ReconcileSummary,
  log: ReconcileLog,
): Promise<void> {
  const stale = await pool.query<Scoped & { provider_payment_id: string }>(
    `${inTurns(
      `SELECT id, merchant_id, provider_payment_id, updated_at FROM payments
       WHERE status IN ('open', 'pending') AND provider_payment_id IS NOT NULL
         AND updated_at < now() - make_interval(secs => $1)`,
      "updated_at, id",
    )}
     LIMIT $2`,
    [options.paymentStaleSeconds, options.limit],
  );
  for (const payment of stale.rows) {
    summary.payments_checked += 1;
    try {
      const reported = await provider.getPayment(payment.provider_payment_id);
      const synced = await inMerchant(pool, payment.merchant_id, (client) =>
        applyProviderStatus(client, payment.id, reported, "reconciliation"),
      );
      summary.payments_changed += synced.changed ? 1 : 0;
    } catch (error) {
      summary.errors += 1;
      log(
        { payment_id: payment.id, error: describeError(error) },
        "payment could not be reconciled",
      );
      if (error instanceof ProviderUnavailableError) {
        // The provider is down: the rest of the list would fail the same way.
        return;
      }
    }
  }
}

/**
 * Payments the provider never confirmed. A payment left `created` this long
 * ago is one whose checkout page, if a page was ever created for it without
 * our knowing, was never handed to anyone: its address is only ever returned
 * on the success path the API did not reach. Such a page can no longer be
 * paid once its 30-minute window has passed, so after the longer orphan age
 * nothing can have been paid and the payment is closed as failed.
 */
async function failOrphans(
  pool: pg.Pool,
  options: ReconcileOptions,
  summary: ReconcileSummary,
  log: ReconcileLog,
): Promise<void> {
  const orphans = await pool.query<Scoped>(
    `${inTurns(
      `SELECT id, merchant_id, created_at FROM payments
       WHERE status = 'created' AND created_at < now() - make_interval(secs => $1)`,
      "created_at, id",
    )}
     LIMIT $2`,
    [options.orphanAfterSeconds, options.limit],
  );
  for (const orphan of orphans.rows) {
    try {
      const isFailed = await inMerchant(pool, orphan.merchant_id, async (client) => {
        const updated = await client.query<PaymentRow>(
          `UPDATE payments SET status = 'failed', version = version + 1
           WHERE id = $1 AND status = 'created'
           RETURNING ${PAYMENT_COLUMNS}`,
          [orphan.id],
        );
        const payment = updated.rows[0];
        if (payment === undefined) {
          return false;
        }
        await recordStatusChange(client, payment, "created", "failed", "reconciliation");
        return true;
      });
      summary.orphans_failed += isFailed ? 1 : 0;
    } catch (error) {
      // One stuck row (a lock timeout, say) must not abort the whole task and
      // skip the refund checks that follow; it is tried again next run.
      summary.errors += 1;
      log({ payment_id: orphan.id, error: describeError(error) }, "orphan could not be failed");
    }
  }
}

interface UnsettledRefund extends Scoped {
  status: "created" | "pending";
  provider_refund_id: string | null;
  provider_payment_id: string | null;
}

/**
 * Refunds without a final answer. One that is still `created` may or may not
 * have reached the provider, so it is looked for there by the id we sent
 * along: found, it is adopted; not found, it never happened and is closed as
 * failed, which frees its amount. It is never sent again from here, so a
 * refund cannot be made twice by reconciliation.
 */
async function checkRefunds(
  pool: pg.Pool,
  provider: PaymentProvider,
  options: ReconcileOptions,
  summary: ReconcileSummary,
  log: ReconcileLog,
): Promise<void> {
  const unsettled = await pool.query<UnsettledRefund>(
    `${inTurns(
      `SELECT refunds.id, refunds.merchant_id, refunds.status, refunds.provider_refund_id,
              refunds.created_at, payments.provider_payment_id
       FROM refunds
       JOIN payments ON payments.id = refunds.payment_id
       WHERE (refunds.status = 'created'
              AND refunds.created_at < now() - make_interval(secs => $1))
          OR (refunds.status = 'pending'
              AND refunds.updated_at < now() - make_interval(secs => $2))`,
      "created_at, id",
    )}
     LIMIT $3`,
    [options.refundAfterSeconds, options.paymentStaleSeconds, options.limit],
  );
  for (const refund of unsettled.rows) {
    summary.refunds_checked += 1;
    try {
      const reported =
        refund.provider_refund_id !== null
          ? await provider.getRefund(refund.provider_refund_id)
          : refund.provider_payment_id === null
            ? undefined
            : await provider.findRefund(refund.provider_payment_id, refund.id);
      const synced = await inMerchant(pool, refund.merchant_id, (client) =>
        reported === undefined
          ? markRefundFailed(client, refund.id)
          : applyRefundStatus(client, refund.id, reported),
      );
      summary.refunds_changed += synced.changed ? 1 : 0;
    } catch (error) {
      summary.errors += 1;
      log({ refund_id: refund.id, error: describeError(error) }, "refund could not be reconciled");
      if (error instanceof ProviderUnavailableError) {
        return;
      }
    }
  }
}

/**
 * Keeps the finding: one review a payment, found once and seen again on every run until a person
 * acknowledges it. Written inside the payment's merchant, as everything the worker writes is.
 */
export async function recordFinding(pool: pg.Pool, payment: Scoped): Promise<void> {
  await inMerchant(pool, payment.merchant_id, async (client) => {
    await client.query(
      `INSERT INTO payment_reviews (payment_id, merchant_id, reason)
       VALUES ($1, $2, 'failed_but_paid')
       ON CONFLICT (payment_id) DO NOTHING`,
      [payment.id, payment.merchant_id],
    );
    // The database stamps the mark. Two statements and not an upsert, because an upsert onto a
    // finding that a person acknowledged a moment ago is refused as an error, and this one simply
    // matches nothing: the finding is theirs now.
    await client.query(
      "UPDATE payment_reviews SET last_seen_at = now() WHERE payment_id = $1 AND acknowledged_at IS NULL",
      [payment.id],
    );
  });
}

/**
 * Payments that failed here recently and have a session at the provider: a
 * failure only a notification announced (a settle-later payment that did not
 * settle). If the provider now says it was paid, the failure was false (a
 * forged or a mistaken event) and money arrived that is not booked. The
 * database will not reopen a failed payment, so this reports it, with a fixed
 * message a log alert can match, keeps it as a review for the merchant's
 * owners and admins (ADR 0040), and leaves the decision to a person. One that
 * a person has acknowledged is not looked at again.
 */
async function recheckAsyncFailures(
  pool: pg.Pool,
  provider: PaymentProvider,
  options: ReconcileOptions,
  summary: ReconcileSummary,
  log: ReconcileLog,
): Promise<void> {
  const lookback = options.asyncFailureLookbackSeconds ?? DEFAULT_ASYNC_FAILURE_LOOKBACK_SECONDS;
  const failed = await pool.query<Scoped & { provider_payment_id: string }>(
    `${inTurns(
      `SELECT id, merchant_id, provider_payment_id, updated_at FROM payments
       WHERE status = 'failed' AND provider_payment_id IS NOT NULL
         AND updated_at > now() - make_interval(secs => $1)
         AND NOT EXISTS (
           SELECT 1 FROM payment_reviews
           WHERE payment_reviews.payment_id = payments.id
             AND payment_reviews.acknowledged_at IS NOT NULL
         )`,
      "updated_at DESC, id",
    )}
     LIMIT $2`,
    [lookback, options.limit],
  );
  for (const payment of failed.rows) {
    summary.failures_rechecked += 1;
    try {
      const reported = await provider.getPayment(payment.provider_payment_id);
      if (reported.status === "paid") {
        summary.failed_but_paid += 1;
        // The alert first: it is the signal that money arrived unbooked, and it must not depend on
        // the table that keeps the finding (not migrated yet, a grant mistake, a transient error).
        log(
          { payment_id: payment.id, merchant_id: payment.merchant_id },
          ALERT_MESSAGES.failedButPaid,
        );
        try {
          await recordFinding(pool, payment);
        } catch (error) {
          summary.errors += 1;
          log(
            { payment_id: payment.id, error: describeError(error) },
            "review could not be recorded",
          );
        }
      }
    } catch (error) {
      summary.errors += 1;
      log(
        { payment_id: payment.id, error: describeError(error) },
        "failure could not be rechecked",
      );
      if (error instanceof ProviderUnavailableError) {
        return;
      }
    }
  }
}

/**
 * Compares what we believe with what the provider knows, for everything that
 * has no final answer yet. Notifications are the fast path; this is what
 * makes the system correct when one is lost, late, or never sent.
 *
 * Safe to run at any time and from several workers at once: every change goes
 * through the same idempotent functions the API and the inbox use.
 */
export async function reconcile(
  pool: pg.Pool,
  provider: PaymentProvider,
  options: ReconcileOptions,
  log: ReconcileLog,
): Promise<ReconcileSummary> {
  const summary: ReconcileSummary = {
    payments_checked: 0,
    payments_changed: 0,
    orphans_failed: 0,
    failures_rechecked: 0,
    failed_but_paid: 0,
    refunds_checked: 0,
    refunds_changed: 0,
    errors: 0,
  };
  await checkPayments(pool, provider, options, summary, log);
  await failOrphans(pool, options, summary, log);
  await checkRefunds(pool, provider, options, summary, log);
  await recheckAsyncFailures(pool, provider, options, summary, log);
  return summary;
}
