import type pg from "pg";
import type { Currency } from "../payments/money.ts";
import type { RefundReason } from "../payments/provider.ts";

/**
 * - created: exists here, the provider has not confirmed it yet.
 * - pending: the provider accepted it, the money has not moved yet.
 * - succeeded: refunded, and booked in the ledger.
 * - failed: it did not happen; its amount can be refunded again.
 */
export type RefundStatus = "created" | "pending" | "succeeded" | "failed";

/** The same edges the refunds trigger enforces in the database. */
const TRANSITIONS: Readonly<Record<RefundStatus, readonly RefundStatus[]>> = {
  created: ["pending", "succeeded", "failed"],
  pending: ["succeeded", "failed"],
  succeeded: [],
  failed: [],
};

export function canRefundTransition(from: RefundStatus, to: RefundStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export interface RefundRow {
  id: string;
  merchant_id: string;
  payment_id: string;
  provider_refund_id: string | null;
  amount_minor: number;
  currency: Currency;
  reason: RefundReason | null;
  status: RefundStatus;
  created_at: Date;
  updated_at: Date;
}

export const REFUND_COLUMNS = `id, merchant_id, payment_id, provider_refund_id, amount_minor,
  currency, reason, status, created_at, updated_at`;

export interface RefundResponse {
  readonly id: string;
  readonly payment_id: string;
  readonly status: RefundStatus;
  readonly amount_minor: number;
  readonly currency: Currency;
  readonly reason: RefundReason | null;
  readonly provider_refund_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export function toRefundResponse(row: RefundRow): RefundResponse {
  return {
    id: row.id,
    payment_id: row.payment_id,
    status: row.status,
    amount_minor: row.amount_minor,
    currency: row.currency,
    reason: row.reason,
    provider_refund_id: row.provider_refund_id,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function findRefund(
  client: pg.PoolClient,
  refundId: string,
): Promise<RefundRow | undefined> {
  const result = await client.query<RefundRow>(
    `SELECT ${REFUND_COLUMNS} FROM refunds WHERE id = $1`,
    [refundId],
  );
  return result.rows[0];
}

export async function refundsOf(client: pg.PoolClient, paymentId: string): Promise<RefundRow[]> {
  const result = await client.query<RefundRow>(
    `SELECT ${REFUND_COLUMNS} FROM refunds WHERE payment_id = $1 ORDER BY created_at, id`,
    [paymentId],
  );
  return result.rows;
}
