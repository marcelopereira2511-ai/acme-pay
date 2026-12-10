import type pg from "pg";
import type { RefundRow } from "../refunds/records.ts";
import type { PaymentRow } from "./records.ts";

type AccountType = "provider_receivable" | "merchant_balance";

async function accountId(
  client: pg.PoolClient,
  merchantId: string,
  type: AccountType,
): Promise<string> {
  // Accounts are created the first time a merchant needs them.
  await client.query(
    `INSERT INTO ledger_accounts (merchant_id, type) VALUES ($1, $2)
     ON CONFLICT (merchant_id, type) DO NOTHING`,
    [merchantId, type],
  );
  const result = await client.query<{ id: string }>(
    "SELECT id FROM ledger_accounts WHERE merchant_id = $1 AND type = $2",
    [merchantId, type],
  );
  const account = result.rows[0];
  if (account === undefined) {
    throw new Error("ledger account missing after insert");
  }
  return account.id;
}

/**
 * Books a paid payment: the provider now owes us the amount (debit
 * provider_receivable) and we owe it to the merchant (credit merchant_balance).
 *
 * Both entries share one transaction id and are written in the caller's
 * database transaction, together with the status change. The database refuses
 * a second capture of the same payment and refuses to commit entries that do
 * not balance.
 */
export async function postPaymentCaptured(
  client: pg.PoolClient,
  payment: PaymentRow,
): Promise<void> {
  const receivable = await accountId(client, payment.merchant_id, "provider_receivable");
  const balance = await accountId(client, payment.merchant_id, "merchant_balance");

  const transaction = await client.query<{ id: string }>(
    `INSERT INTO ledger_transactions (merchant_id, payment_id, kind, currency)
     VALUES ($1, $2, 'payment_captured', $3)
     RETURNING id`,
    [payment.merchant_id, payment.id, payment.currency],
  );
  const transactionId = transaction.rows[0]?.id;
  if (transactionId === undefined) {
    throw new Error("ledger transaction missing after insert");
  }

  await client.query(
    `INSERT INTO ledger_entries (transaction_id, merchant_id, account_id, direction, amount_minor)
     VALUES ($1, $2, $3, 'debit', $5), ($1, $2, $4, 'credit', $5)`,
    [transactionId, payment.merchant_id, receivable, balance, payment.amount_minor],
  );
}

/**
 * Books a refund that succeeded, undoing that part of the capture: we owe the
 * merchant less (debit merchant_balance) and the provider owes us less (credit
 * provider_receivable).
 *
 * Written in the caller's database transaction, together with the status
 * change. The database refuses a second transaction for the same refund, one
 * for a refund that did not succeed, and one for another amount.
 */
export async function postPaymentRefunded(
  client: pg.PoolClient,
  refund: Pick<RefundRow, "id" | "merchant_id" | "payment_id" | "amount_minor" | "currency">,
): Promise<void> {
  const receivable = await accountId(client, refund.merchant_id, "provider_receivable");
  const balance = await accountId(client, refund.merchant_id, "merchant_balance");

  const transaction = await client.query<{ id: string }>(
    `INSERT INTO ledger_transactions (merchant_id, payment_id, refund_id, kind, currency)
     VALUES ($1, $2, $3, 'payment_refunded', $4)
     RETURNING id`,
    [refund.merchant_id, refund.payment_id, refund.id, refund.currency],
  );
  const transactionId = transaction.rows[0]?.id;
  if (transactionId === undefined) {
    throw new Error("ledger transaction missing after insert");
  }

  await client.query(
    `INSERT INTO ledger_entries (transaction_id, merchant_id, account_id, direction, amount_minor)
     VALUES ($1, $2, $3, 'debit', $5), ($1, $2, $4, 'credit', $5)`,
    [transactionId, refund.merchant_id, balance, receivable, refund.amount_minor],
  );
}

interface Movement {
  readonly merchantId: string;
  readonly paymentId: string | null;
  readonly payoutId: string | null;
  readonly disputeId: string | null;
  readonly kind: "payout_paid" | "dispute_withdrawn" | "dispute_reinstated";
  readonly currency: string;
  readonly amountMinor: number;
  /** The account debited; the other one is credited. */
  readonly debit: AccountType;
}

async function postMovement(client: pg.PoolClient, movement: Movement): Promise<void> {
  const credit: AccountType =
    movement.debit === "merchant_balance" ? "provider_receivable" : "merchant_balance";
  const debitId = await accountId(client, movement.merchantId, movement.debit);
  const creditId = await accountId(client, movement.merchantId, credit);

  const transaction = await client.query<{ id: string }>(
    `INSERT INTO ledger_transactions (merchant_id, payment_id, payout_id, dispute_id, kind, currency)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [
      movement.merchantId,
      movement.paymentId,
      movement.payoutId,
      movement.disputeId,
      movement.kind,
      movement.currency,
    ],
  );
  const transactionId = transaction.rows[0]?.id;
  if (transactionId === undefined) {
    throw new Error("ledger transaction missing after insert");
  }
  await client.query(
    `INSERT INTO ledger_entries (transaction_id, merchant_id, account_id, direction, amount_minor)
     VALUES ($1, $2, $3, 'debit', $5), ($1, $2, $4, 'credit', $5)`,
    [transactionId, movement.merchantId, debitId, creditId, movement.amountMinor],
  );
}

/**
 * Books a simulated payout: we owe the merchant less (debit merchant_balance) and the provider
 * owes us less (credit provider_receivable). Written in the caller's transaction, after the payout
 * row; the database refuses a payout that is not booked, one booked for another amount, and one
 * that is more than the balance (ADR 0044).
 */
export async function postPayoutPaid(
  client: pg.PoolClient,
  payout: { id: string; merchant_id: string; amount_minor: number; currency: string },
): Promise<void> {
  await postMovement(client, {
    merchantId: payout.merchant_id,
    paymentId: null,
    payoutId: payout.id,
    disputeId: null,
    kind: "payout_paid",
    currency: payout.currency,
    amountMinor: payout.amount_minor,
    debit: "merchant_balance",
  });
}

export interface BookedDispute {
  readonly id: string;
  readonly merchant_id: string;
  readonly payment_id: string;
  readonly amount_minor: number;
  readonly currency: string;
}

/**
 * Books a dispute's funds: taken from the merchant when the dispute stops being a warning (debit
 * merchant_balance, credit provider_receivable), and given back, turned round, when it ends in the
 * merchant's favour. Once each: the database allows one transaction of each kind a dispute.
 */
export async function postDisputeFunds(
  client: pg.PoolClient,
  dispute: BookedDispute,
  kind: "dispute_withdrawn" | "dispute_reinstated",
): Promise<void> {
  await postMovement(client, {
    merchantId: dispute.merchant_id,
    paymentId: dispute.payment_id,
    payoutId: null,
    disputeId: dispute.id,
    kind,
    currency: dispute.currency,
    amountMinor: dispute.amount_minor,
    debit: kind === "dispute_withdrawn" ? "merchant_balance" : "provider_receivable",
  });
}

export interface LedgerEntryResponse {
  readonly transaction_id: string;
  readonly kind: string;
  readonly account: AccountType;
  readonly direction: "debit" | "credit";
  readonly amount_minor: number;
  readonly currency: string;
  readonly created_at: Date;
}

export async function ledgerEntriesOf(
  client: pg.PoolClient,
  paymentId: string,
): Promise<LedgerEntryResponse[]> {
  const result = await client.query<LedgerEntryResponse>(
    `SELECT ledger_transactions.id AS transaction_id, ledger_transactions.kind,
            ledger_accounts.type AS account, ledger_entries.direction,
            ledger_entries.amount_minor, ledger_transactions.currency,
            ledger_entries.created_at
     FROM ledger_entries
     JOIN ledger_transactions ON ledger_transactions.id = ledger_entries.transaction_id
     JOIN ledger_accounts ON ledger_accounts.id = ledger_entries.account_id
     WHERE ledger_transactions.payment_id = $1
     ORDER BY ledger_entries.id`,
    [paymentId],
  );
  return result.rows;
}
