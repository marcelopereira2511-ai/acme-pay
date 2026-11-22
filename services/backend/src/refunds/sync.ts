import type pg from "pg";
import { postPaymentRefunded } from "../payments/ledger.ts";
import type { ProviderRefund } from "../payments/provider.ts";
import { HttpError, notFound } from "../shared/errors.ts";
import { canRefundTransition, findRefund, REFUND_COLUMNS, type RefundRow } from "./records.ts";

const MAX_ATTEMPTS = 3;
const HTTP_CONFLICT = 409;
const HTTP_BAD_GATEWAY = 502;

export interface RefundSyncResult {
  readonly refund: RefundRow;
  /** False when the report was old news and nothing was written. */
  readonly changed: boolean;
}

/**
 * Brings our record of a refund in line with what the provider reports. The
 * API, the inbox and reconciliation all end here.
 *
 * Safe to call any number of times and in any order: the same status again
 * changes nothing, a status that is not a step forward is ignored, and of two
 * callers racing on one refund only one update matches the status it read.
 *
 * The status change and the ledger posting are one database transaction:
 * there is never a succeeded refund without its ledger entries.
 */
export async function applyRefundStatus(
  client: pg.PoolClient,
  refundId: string,
  reported: ProviderRefund,
): Promise<RefundSyncResult> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const refund = await findRefund(client, refundId);
    if (refund === undefined) {
      throw notFound();
    }
    if (
      (refund.provider_refund_id !== null && refund.provider_refund_id !== reported.id) ||
      reported.amountMinor !== refund.amount_minor ||
      reported.currency !== refund.currency
    ) {
      // The provider is describing a different refund than ours. Booking it
      // would put a wrong amount in the ledger, so nothing is changed.
      throw new HttpError(HTTP_BAD_GATEWAY, "provider_mismatch", "Provider data does not match");
    }
    if (!canRefundTransition(refund.status, reported.status)) {
      return { refund, changed: false };
    }

    const updated = await client.query<RefundRow>(
      `UPDATE refunds SET status = $3, provider_refund_id = $4
       WHERE id = $1 AND status = $2
       RETURNING ${REFUND_COLUMNS}`,
      [refund.id, refund.status, reported.status, reported.id],
    );
    const current = updated.rows[0];
    if (current === undefined) {
      // Someone else changed the refund since it was read. Look again.
      continue;
    }
    if (current.status === "succeeded") {
      await postPaymentRefunded(client, current);
    }
    return { refund: current, changed: true };
  }
  throw new HttpError(HTTP_CONFLICT, "conflict", "The refund is being updated, try again");
}

/**
 * The provider refused the refund, or never received it: it will not happen.
 * Only a refund the provider has not confirmed can end this way.
 */
export async function markRefundFailed(
  client: pg.PoolClient,
  refundId: string,
): Promise<RefundSyncResult> {
  const updated = await client.query<RefundRow>(
    `UPDATE refunds SET status = 'failed'
     WHERE id = $1 AND status = 'created'
     RETURNING ${REFUND_COLUMNS}`,
    [refundId],
  );
  const failed = updated.rows[0];
  if (failed !== undefined) {
    return { refund: failed, changed: true };
  }
  const refund = await findRefund(client, refundId);
  if (refund === undefined) {
    throw notFound();
  }
  return { refund, changed: false };
}
