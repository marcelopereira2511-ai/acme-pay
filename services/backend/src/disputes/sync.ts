import type pg from "pg";
import { postDisputeFunds } from "../payments/ledger.ts";
import type { ProviderDispute, ProviderDisputeStatus } from "../payments/provider.ts";
import { HttpError } from "../shared/errors.ts";

const HTTP_BAD_GATEWAY = 502;

/** The statuses at which a dispute is only an inquiry and no money has moved. */
function isWarning(status: ProviderDisputeStatus): boolean {
  return status.startsWith("warning_");
}

/** The statuses that end a dispute in the merchant's favour, and give its funds back. */
function isInMerchantFavour(status: ProviderDisputeStatus): boolean {
  return status === "won" || status === "charge_refunded";
}

const FINAL: readonly ProviderDisputeStatus[] = [
  "warning_closed",
  "won",
  "lost",
  "charge_refunded",
];

// The order the database enforces (`dispute_status_rank`, migration 0020): only forward.
const RANK: Readonly<Record<ProviderDisputeStatus, number>> = {
  warning_needs_response: 0,
  warning_under_review: 1,
  warning_closed: 2,
  needs_response: 3,
  under_review: 4,
  won: 5,
  lost: 5,
  charge_refunded: 5,
};

interface DisputeRow {
  id: string;
  merchant_id: string;
  payment_id: string;
  amount_minor: number;
  currency: string;
  status: ProviderDisputeStatus;
}

const COLUMNS = "id, merchant_id, payment_id, amount_minor, currency, status";

export interface DisputeSyncResult {
  /** False when the report was old news and nothing was written. */
  readonly changed: boolean;
}

function mismatch(): HttpError {
  return new HttpError(HTTP_BAD_GATEWAY, "provider_mismatch", "Provider data does not match");
}

/**
 * Brings our record of a dispute in line with what the provider reports, and books its funds. The
 * inbox is the only caller, inside the merchant of the payment disputed.
 *
 * Safe to call any number of times and in any order: the same status again, or one that is not a
 * step forward, changes nothing; funds are withdrawn the first time the dispute is past the warning
 * stage and reinstated the first time it ends in the merchant's favour, and the ledger and the
 * database each allow that once. The status change and the bookings are one database transaction,
 * and the database refuses to commit one without the other.
 */
export async function applyDisputeStatus(
  client: pg.PoolClient,
  payment: { readonly id: string; readonly merchantId: string },
  reported: ProviderDispute,
): Promise<DisputeSyncResult> {
  // Made if new, in one statement: of two events for one new dispute handled at once, the second
  // waits for the first's commit and finds the row, instead of failing on the unique key and
  // spending an attempt.
  const inserted = await client.query<DisputeRow>(
    `INSERT INTO disputes (merchant_id, payment_id, provider_dispute_id, amount_minor, currency,
                           reason, status, evidence_due_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (provider_dispute_id) DO NOTHING
     RETURNING ${COLUMNS}`,
    [
      payment.merchantId,
      payment.id,
      reported.id,
      reported.amountMinor,
      reported.currency,
      reported.reason,
      reported.status,
      reported.evidenceDueBy ?? null,
    ],
  );
  let dispute = inserted.rows[0];
  if (dispute === undefined) {
    // Known already. Locked, so of two events for one dispute the second reads what the first left.
    const found = await client.query<DisputeRow>(
      `SELECT ${COLUMNS} FROM disputes WHERE provider_dispute_id = $1 FOR UPDATE`,
      [reported.id],
    );
    const existing = found.rows[0];
    if (existing === undefined) {
      throw new Error("dispute missing after conflict");
    }
    if (
      existing.payment_id !== payment.id ||
      existing.amount_minor !== reported.amountMinor ||
      existing.currency !== reported.currency
    ) {
      // The provider is describing a different dispute than ours. Booking it would put a wrong
      // amount in the ledger, so nothing is changed.
      throw mismatch();
    }
    if (FINAL.includes(existing.status) || RANK[reported.status] <= RANK[existing.status]) {
      return { changed: false };
    }
    const updated = await client.query<DisputeRow>(
      `UPDATE disputes SET status = $2, evidence_due_by = $3
       WHERE id = $1
       RETURNING ${COLUMNS}`,
      [existing.id, reported.status, reported.evidenceDueBy ?? null],
    );
    dispute = updated.rows[0];
    if (dispute === undefined) {
      throw new Error("dispute missing after update");
    }
  }

  await bookFunds(client, dispute);
  return { changed: true };
}

async function bookFunds(client: pg.PoolClient, dispute: DisputeRow): Promise<void> {
  const booked = await client.query<{ kind: string }>(
    "SELECT kind FROM ledger_transactions WHERE dispute_id = $1",
    [dispute.id],
  );
  const has = (kind: string) => booked.rows.some((row) => row.kind === kind);
  if (!isWarning(dispute.status) && !has("dispute_withdrawn")) {
    await postDisputeFunds(client, dispute, "dispute_withdrawn");
  }
  if (isInMerchantFavour(dispute.status) && !has("dispute_reinstated")) {
    await postDisputeFunds(client, dispute, "dispute_reinstated");
  }
}
