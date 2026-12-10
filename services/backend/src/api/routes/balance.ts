import type { FastifyInstance } from "fastify";
import { withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";

interface KindRow {
  kind: string;
  net: string;
}

/**
 * What the merchant is owed, read from the ledger and never stored: the sum of its
 * merchant_balance account, and where it came from, by the kind of transaction that moved it
 * (ADR 0044). A credit raises it and a debit lowers it. The single currency of the system
 * is the response's.
 */
export function registerBalanceRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.get("/balance", async (request) =>
    withMerchantContext(deps.pool, request, "balance:read", async (context) => {
      const result = await context.client.query<KindRow>(
        `SELECT ledger_transactions.kind,
                sum(CASE ledger_entries.direction WHEN 'credit' THEN ledger_entries.amount_minor
                                                  ELSE -ledger_entries.amount_minor END)::text AS net
         FROM ledger_entries
         JOIN ledger_accounts ON ledger_accounts.id = ledger_entries.account_id
         JOIN ledger_transactions ON ledger_transactions.id = ledger_entries.transaction_id
         WHERE ledger_entries.merchant_id = $1 AND ledger_accounts.type = 'merchant_balance'
         GROUP BY ledger_transactions.kind`,
        [context.merchantId],
      );
      const net = new Map(result.rows.map((row) => [row.kind, Number(row.net)]));
      const of = (kind: string): number => net.get(kind) ?? 0;
      const total = result.rows.reduce((sum, row) => sum + Number(row.net), 0);
      return {
        data: {
          currency: "EUR",
          available_minor: total,
          captured_minor: of("payment_captured"),
          refunded_minor: -of("payment_refunded"),
          // What disputes have taken from the balance and not given back.
          disputed_minor: -(of("dispute_withdrawn") + of("dispute_reinstated")),
          paid_out_minor: -of("payout_paid"),
        },
      };
    }),
  );
}
