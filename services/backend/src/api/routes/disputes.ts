import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { parseInput } from "../../shared/validation.ts";
import { withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";
import { createKeysetCursor } from "../keyset-cursor.ts";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const MAX_CURSOR_LENGTH = 255;

const listQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
});

const cursors = createKeysetCursor(z.uuid());

interface DisputeRow {
  id: string;
  payment_id: string;
  provider_dispute_id: string;
  amount_minor: number;
  currency: string;
  reason: string;
  status: string;
  evidence_due_by: Date | null;
  created_at: Date;
  updated_at: Date;
  cursor_time: string;
}

/**
 * The provider's disputes about the merchant's payments, read-only: the worker keeps them as the
 * provider reports them (ADR 0044), and answering one is done at the provider.
 */
export function registerDisputeRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.get("/disputes", async (request) => {
    const query = parseInput(listQuerySchema, request.query);
    const after = cursors.decode(query.cursor);
    return withMerchantContext(deps.pool, request, "disputes:read", async (context) => {
      const result = await context.client.query<DisputeRow>(
        `SELECT id, payment_id, provider_dispute_id, amount_minor, currency, reason, status,
                evidence_due_by, created_at, updated_at,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS cursor_time
         FROM disputes
         WHERE merchant_id = $1
           AND ($2::text IS NULL
                OR (created_at, id) < (($2::text || '+00')::timestamptz, $3::uuid))
         ORDER BY created_at DESC, id DESC
         LIMIT $4`,
        [context.merchantId, after?.[0] ?? null, after?.[1] ?? null, query.limit + 1],
      );
      const page = result.rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        data: page.map((row) => ({
          id: row.id,
          payment_id: row.payment_id,
          provider_dispute_id: row.provider_dispute_id,
          amount_minor: row.amount_minor,
          currency: row.currency,
          reason: row.reason,
          status: row.status,
          evidence_due_by: row.evidence_due_by?.toISOString() ?? null,
          created_at: row.created_at.toISOString(),
          updated_at: row.updated_at.toISOString(),
        })),
        next_cursor:
          result.rows.length > query.limit && last !== undefined ? cursors.encode(last) : null,
      };
    });
  });
}
