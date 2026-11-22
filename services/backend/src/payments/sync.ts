import type pg from "pg";
import { HttpError, notFound } from "../shared/errors.ts";
import { postPaymentCaptured } from "./ledger.ts";
import type { ProviderPayment } from "./provider.ts";
import {
  type EventSource,
  findPayment,
  PAYMENT_COLUMNS,
  type PaymentRow,
  recordStatusChange,
} from "./records.ts";
import { canTransition, type PaymentStatus } from "./state.ts";

/**
 * What is known about a payment at the provider. `failed` is not a status the
 * provider reports for a payment: it comes from the notification that a
 * payment which settles later did not settle.
 */
export interface ReportedPayment extends Pick<ProviderPayment, "id" | "amountMinor" | "currency"> {
  readonly status: Exclude<PaymentStatus, "created">;
}

export interface SyncResult {
  readonly payment: PaymentRow;
  /** False when the report was old news and nothing was written. */
  readonly changed: boolean;
}

const MAX_ATTEMPTS = 3;
const HTTP_CONFLICT = 409;
const HTTP_BAD_GATEWAY = 502;

/**
 * Brings our record of a payment in line with what the provider reports.
 *
 * Safe to call any number of times, in any order, from any number of
 * requests at once:
 * - the same status again changes nothing;
 * - a status that is not a step forward (stale or out-of-order news) is ignored;
 * - two callers racing on the same payment are separated by the version
 *   column: one update wins, the other re-reads and finds nothing left to do.
 *
 * The status change, its history row and the ledger posting are one database
 * transaction: there is never a paid payment without its ledger entries.
 */
export async function applyProviderStatus(
  client: pg.PoolClient,
  paymentId: string,
  reported: ReportedPayment,
  source: EventSource,
): Promise<SyncResult> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const payment = await findPayment(client, paymentId);
    if (payment === undefined) {
      throw notFound();
    }
    if (payment.status === reported.status || !canTransition(payment.status, reported.status)) {
      return { payment, changed: false };
    }
    if (
      reported.id !== payment.provider_payment_id ||
      reported.amountMinor !== payment.amount_minor ||
      reported.currency !== payment.currency
    ) {
      // The provider is describing a different payment than ours. Booking it
      // would put a wrong amount in the ledger, so nothing is changed.
      throw new HttpError(HTTP_BAD_GATEWAY, "provider_mismatch", "Provider data does not match");
    }

    const updated = await client.query<PaymentRow>(
      `UPDATE payments SET status = $3, version = version + 1
       WHERE id = $1 AND version = $2
       RETURNING ${PAYMENT_COLUMNS}`,
      [payment.id, payment.version, reported.status],
    );
    const current = updated.rows[0];
    if (current === undefined) {
      // Someone else changed the payment since it was read. Look again.
      continue;
    }

    await recordStatusChange(client, current, payment.status, current.status, source);
    if (current.status === "paid") {
      await postPaymentCaptured(client, current);
    }
    return { payment: current, changed: true };
  }
  throw new HttpError(HTTP_CONFLICT, "conflict", "The payment is being updated, try again");
}
