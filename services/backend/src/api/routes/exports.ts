import type { FastifyInstance, FastifyReply } from "fastify";
import type pg from "pg";
import { type CsvValue, toCsv } from "../../exports/csv.ts";
import {
  momentRangeSchema,
  type PaymentSearch,
  paymentSearchClause,
  paymentSearchSchema,
} from "../../payments/search.ts";
import { HttpError } from "../../shared/errors.ts";
import { parseInput } from "../../shared/validation.ts";
import { type MerchantContext, withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";

/** The most rows one export holds. Past it the request is refused, never cut short in silence. */
export const EXPORT_MAX_ROWS = 10_000;

const HTTP_UNPROCESSABLE = 422;
const ISO_DAY_LENGTH = 10;

interface Built {
  readonly header: readonly string[];
  readonly rows: readonly (readonly CsvValue[])[];
}

type Kind = "payments" | "ledger" | "reconciliation";

function tooLarge(): HttpError {
  return new HttpError(
    HTTP_UNPROCESSABLE,
    "export_too_large",
    "Too many rows for one export. Narrow the filters or the dates and try again.",
  );
}

function iso(date: Date): string {
  return date.toISOString();
}

/**
 * What the audit entry says was asked for: how many rows came out, and only the filters that were
 * set. A search is recorded by its length and never its text: it is often a customer's name or
 * address, and the audit log is kept five years.
 */
function auditDetail(
  rows: number,
  filters: {
    status?: readonly string[] | undefined;
    q?: string | undefined;
    created_from?: string | undefined;
    created_before?: string | undefined;
  },
): Record<string, string | number> {
  return {
    rows,
    ...(filters.status === undefined ? {} : { status: filters.status.join(",") }),
    ...(filters.q === undefined ? {} : { search_length: filters.q.length }),
    ...(filters.created_from === undefined ? {} : { created_from: filters.created_from }),
    ...(filters.created_before === undefined ? {} : { created_before: filters.created_before }),
  };
}

interface PaymentExportRow {
  id: string;
  created_at: Date;
  status: string;
  amount_minor: number;
  currency: string;
  description: string;
  provider_payment_id: string | null;
}

async function buildPayments(
  client: pg.PoolClient,
  search: PaymentSearch,
  limit: number,
): Promise<Built> {
  const clause = paymentSearchClause(search, 1);
  const result = await client.query<PaymentExportRow>(
    `SELECT id, created_at, status, amount_minor, currency, description, provider_payment_id
     FROM payments
     WHERE ${clause.sql}
     ORDER BY created_at DESC, id DESC
     LIMIT $${clause.values.length + 1}`,
    [...clause.values, limit + 1],
  );
  return {
    header: [
      "id",
      "created_at",
      "status",
      "amount_minor",
      "currency",
      "description",
      "provider_payment_id",
    ],
    rows: result.rows.map((row) => [
      row.id,
      iso(row.created_at),
      row.status,
      row.amount_minor,
      row.currency,
      row.description,
      row.provider_payment_id,
    ]),
  };
}

interface LedgerExportRow {
  entry_id: string;
  transaction_id: string;
  /** Empty for a payout, which is about no payment. */
  payment_id: string | null;
  kind: string;
  refund_id: string | null;
  payout_id: string | null;
  dispute_id: string | null;
  account: string;
  direction: string;
  amount_minor: number;
  currency: string;
  created_at: Date;
}

async function buildLedger(
  client: pg.PoolClient,
  merchantId: string,
  range: { created_from?: string | undefined; created_before?: string | undefined },
  limit: number,
): Promise<Built> {
  const result = await client.query<LedgerExportRow>(
    `SELECT ledger_entries.id::text AS entry_id, ledger_entries.transaction_id,
            ledger_transactions.payment_id, ledger_transactions.kind,
            ledger_transactions.refund_id, ledger_accounts.type AS account,
            ledger_entries.direction, ledger_entries.amount_minor,
            ledger_transactions.currency, ledger_entries.created_at,
            ledger_transactions.payout_id, ledger_transactions.dispute_id
     FROM ledger_entries
     JOIN ledger_transactions ON ledger_transactions.id = ledger_entries.transaction_id
     JOIN ledger_accounts ON ledger_accounts.id = ledger_entries.account_id
     WHERE ledger_entries.merchant_id = $1
       AND ($2::timestamptz IS NULL OR ledger_entries.created_at >= $2::timestamptz)
       AND ($3::timestamptz IS NULL OR ledger_entries.created_at < $3::timestamptz)
     ORDER BY ledger_entries.id
     LIMIT $4`,
    [merchantId, range.created_from ?? null, range.created_before ?? null, limit + 1],
  );
  return {
    header: [
      "entry_id",
      "transaction_id",
      "payment_id",
      "kind",
      "refund_id",
      "account",
      "direction",
      "amount_minor",
      "currency",
      "created_at",
      "payout_id",
      "dispute_id",
    ],
    rows: result.rows.map((row) => [
      row.entry_id,
      row.transaction_id,
      row.payment_id,
      row.kind,
      row.refund_id,
      row.account,
      row.direction,
      row.amount_minor,
      row.currency,
      iso(row.created_at),
      row.payout_id,
      row.dispute_id,
    ]),
  };
}

interface ReconciliationRow {
  payment_id: string;
  created_at: Date;
  status: string;
  currency: string;
  amount_minor: number;
  provider_payment_id: string | null;
  ledger_captured_minor: number;
  refunds_succeeded_minor: number;
  ledger_refunded_minor: number;
}

// What the ledger holds for a payment, on the account the merchant is owed from: the credit of its
// capture and the debits of its refunds. Read as the merchant's balance, which is the side a
// merchant reconciles against.
const LEDGER_SUM = `
  coalesce((
    SELECT sum(entries.amount_minor)
    FROM ledger_entries AS entries
    JOIN ledger_transactions AS transactions ON transactions.id = entries.transaction_id
    JOIN ledger_accounts AS accounts ON accounts.id = entries.account_id
    WHERE transactions.payment_id = payments.id
      AND transactions.kind = $KIND
      AND accounts.type = 'merchant_balance'
      AND entries.direction = $DIRECTION
  ), 0)::int`;

function ledgerSum(
  kind: "payment_captured" | "payment_refunded",
  direction: "credit" | "debit",
): string {
  return LEDGER_SUM.replace("$KIND", `'${kind}'`).replace("$DIRECTION", `'${direction}'`);
}

/**
 * A payment agrees with its ledger and its refunds when what the ledger captured is the amount if
 * the payment is paid and nothing if it is not, and the refunds that succeeded are what the ledger
 * booked back. The database enforces the first two for new writes; this is how a merchant, or an
 * auditor, sees that it held at the moment of the export.
 */
function agrees(row: ReconciliationRow): boolean {
  const captured = row.status === "paid" ? row.amount_minor : 0;
  return (
    row.ledger_captured_minor === captured &&
    row.refunds_succeeded_minor === row.ledger_refunded_minor
  );
}

async function buildReconciliation(
  client: pg.PoolClient,
  search: PaymentSearch,
  limit: number,
): Promise<Built> {
  const clause = paymentSearchClause(search, 1);
  const result = await client.query<ReconciliationRow>(
    `SELECT payments.id AS payment_id, payments.created_at, payments.status, payments.currency,
            payments.amount_minor, payments.provider_payment_id,
            ${ledgerSum("payment_captured", "credit")} AS ledger_captured_minor,
            coalesce((
              SELECT sum(refunds.amount_minor) FROM refunds
              WHERE refunds.payment_id = payments.id AND refunds.status = 'succeeded'
            ), 0)::int AS refunds_succeeded_minor,
            ${ledgerSum("payment_refunded", "debit")} AS ledger_refunded_minor
     FROM payments
     WHERE ${clause.sql}
     ORDER BY payments.created_at DESC, payments.id DESC
     LIMIT $${clause.values.length + 1}`,
    [...clause.values, limit + 1],
  );
  return {
    header: [
      "payment_id",
      "created_at",
      "status",
      "currency",
      "amount_minor",
      "provider_payment_id",
      "ledger_captured_minor",
      "refunds_succeeded_minor",
      "ledger_refunded_minor",
      "ledger_net_minor",
      "reconciled",
    ],
    rows: result.rows.map((row) => [
      row.payment_id,
      iso(row.created_at),
      row.status,
      row.currency,
      row.amount_minor,
      row.provider_payment_id,
      row.ledger_captured_minor,
      row.refunds_succeeded_minor,
      row.ledger_refunded_minor,
      row.ledger_captured_minor - row.ledger_refunded_minor,
      agrees(row) ? "yes" : "no",
    ]),
  };
}

/**
 * Builds a file inside the merchant's transaction (so row-level security limits every row to the
 * merchant and the audit entry is written with the read), refuses one over the limit, and records
 * who asked for what. Nothing is written for a refused request: the entry follows the check.
 */
async function exportFile(
  context: MerchantContext,
  kind: Kind,
  maxRows: number,
  filters: Parameters<typeof auditDetail>[1],
  build: (limit: number) => Promise<Built>,
): Promise<string> {
  // The builders read one row more than the limit, to tell "exactly the limit" from "over it".
  const built = await build(maxRows);
  if (built.rows.length > maxRows) {
    throw tooLarge();
  }
  await context.client.query(
    `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, detail, trace_id)
     VALUES ($1, $2, $3, NULL, $4, $5)`,
    [
      context.merchantId,
      context.identity.userId,
      `export.${kind}`,
      JSON.stringify(auditDetail(built.rows.length, filters)),
      context.traceId,
    ],
  );
  return toCsv(built.header, built.rows);
}

function sendCsv(reply: FastifyReply, kind: Kind, now: Date, file: string): FastifyReply {
  return reply
    .header("content-type", "text/csv; charset=utf-8")
    .header(
      "content-disposition",
      `attachment; filename="${kind}-${now.toISOString().slice(0, ISO_DAY_LENGTH)}.csv"`,
    )
    .header("x-content-type-options", "nosniff")
    .send(file);
}

/**
 * CSV exports (ADR 0038): the payments list's filters as a file, the ledger, and a reconciliation of
 * payments against the ledger and the refunds. They need `exports:read` (owner, admin, analyst),
 * each is limited in rows and in how often it may be asked for, and each leaves an audit entry.
 */
export function registerExportRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  const maxRows = deps.exportMaxRows ?? EXPORT_MAX_ROWS;

  app.get("/exports/payments.csv", async (request, reply) => {
    const search = parseInput(paymentSearchSchema, request.query);
    const file = await withMerchantContext(deps.pool, request, "exports:read", (context) =>
      exportFile(context, "payments", maxRows, search, (limit) =>
        buildPayments(context.client, search, limit),
      ),
    );
    return sendCsv(reply, "payments", deps.now(), file);
  });

  app.get("/exports/ledger.csv", async (request, reply) => {
    const range = parseInput(momentRangeSchema, request.query);
    const file = await withMerchantContext(deps.pool, request, "exports:read", (context) =>
      exportFile(context, "ledger", maxRows, range, (limit) =>
        buildLedger(context.client, context.merchantId, range, limit),
      ),
    );
    return sendCsv(reply, "ledger", deps.now(), file);
  });

  app.get("/exports/reconciliation.csv", async (request, reply) => {
    const search = parseInput(paymentSearchSchema, request.query);
    const file = await withMerchantContext(deps.pool, request, "exports:read", (context) =>
      exportFile(context, "reconciliation", maxRows, search, (limit) =>
        buildReconciliation(context.client, search, limit),
      ),
    );
    return sendCsv(reply, "reconciliation", deps.now(), file);
  });
}
