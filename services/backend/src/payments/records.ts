import type pg from "pg";
import type { Currency } from "./money.ts";
import type { PaymentStatus } from "./state.ts";

export interface PaymentRow {
  id: string;
  merchant_id: string;
  provider_payment_id: string | null;
  amount_minor: number;
  currency: Currency;
  description: string;
  status: PaymentStatus;
  checkout_url: string | null;
  version: number;
  /** How many provider attempts ended in a failure the provider will replay. */
  provider_attempt: number;
  created_at: Date;
  updated_at: Date;
}

export const PAYMENT_COLUMNS = `id, merchant_id, provider_payment_id, amount_minor, currency,
  description, status, checkout_url, version, provider_attempt, created_at, updated_at`;

/** The payment as the API returns it. The merchant id is implied by the caller and left out. */
export interface PaymentResponse {
  readonly id: string;
  readonly status: PaymentStatus;
  readonly amount_minor: number;
  readonly currency: Currency;
  readonly description: string;
  readonly provider_payment_id: string | null;
  readonly checkout_url: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export function toPaymentResponse(row: PaymentRow): PaymentResponse {
  return {
    id: row.id,
    status: row.status,
    amount_minor: row.amount_minor,
    currency: row.currency,
    description: row.description,
    provider_payment_id: row.provider_payment_id,
    checkout_url: row.checkout_url,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/** Row-level security already limits this to the current merchant; the id alone is enough. */
export async function findPayment(
  client: pg.PoolClient,
  paymentId: string,
): Promise<PaymentRow | undefined> {
  const result = await client.query<PaymentRow>(
    `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE id = $1`,
    [paymentId],
  );
  return result.rows[0];
}

/**
 * Who reported a status change: the API creating the payment, a manual
 * refresh asking the provider, a provider notification, or reconciliation.
 */
export type EventSource = "api" | "provider" | "webhook" | "reconciliation";

export async function recordStatusChange(
  client: pg.PoolClient,
  payment: Pick<PaymentRow, "id" | "merchant_id">,
  fromStatus: PaymentStatus | null,
  toStatus: PaymentStatus,
  source: EventSource,
): Promise<void> {
  await client.query(
    `INSERT INTO payment_events (payment_id, merchant_id, from_status, to_status, source)
     VALUES ($1, $2, $3, $4, $5)`,
    [payment.id, payment.merchant_id, fromStatus, toStatus, source],
  );
}
