import type pg from "pg";
import { setMerchantScope, withTransaction } from "../db/tenant.ts";
import { type PaymentProvider, ProviderUnavailableError } from "../payments/provider.ts";
import { PAYMENT_COLUMNS, type PaymentRow, recordStatusChange } from "../payments/records.ts";
import { applyProviderStatus } from "../payments/sync.ts";
import { applyRefundStatus, markRefundFailed } from "../refunds/sync.ts";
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
}

export interface ReconcileSummary {
  payments_checked: number;
  payments_changed: number;
  /** Payments the provider never confirmed, now marked failed. */
  orphans_failed: number;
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
    `SELECT id, merchant_id, provider_payment_id FROM payments
     WHERE status IN ('open', 'pending') AND provider_payment_id IS NOT NULL
       AND updated_at < now() - make_interval(secs => $1)
     ORDER BY updated_at, id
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
    `SELECT id, merchant_id FROM payments
     WHERE status = 'created' AND created_at < now() - make_interval(secs => $1)
     ORDER BY created_at, id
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
    `SELECT refunds.id, refunds.merchant_id, refunds.status, refunds.provider_refund_id,
            payments.provider_payment_id
     FROM refunds
     JOIN payments ON payments.id = refunds.payment_id
     WHERE (refunds.status = 'created'
            AND refunds.created_at < now() - make_interval(secs => $1))
        OR (refunds.status = 'pending'
            AND refunds.updated_at < now() - make_interval(secs => $2))
     ORDER BY refunds.created_at, refunds.id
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
    refunds_checked: 0,
    refunds_changed: 0,
    errors: 0,
  };
  await checkPayments(pool, provider, options, summary, log);
  await failOrphans(pool, options, summary, log);
  await checkRefunds(pool, provider, options, summary, log);
  return summary;
}
