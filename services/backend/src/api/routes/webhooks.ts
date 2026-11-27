import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { parseInput } from "../../shared/validation.ts";
import { withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

// bigint's maximum: a cursor above it would make Postgres raise rather than
// return an empty page, so it is rejected as a bad request here instead.
const MAX_BIGINT = 9223372036854775807n;

// The inbox is keyset-paginated on its monotonic id, newest first. The cursor
// is the id of the last row seen, kept opaque to the client as a plain string.
const listQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  cursor: z
    .string()
    .regex(/^\d{1,19}$/)
    .refine((value) => BigInt(value) <= MAX_BIGINT)
    .optional(),
});

interface InboxRow {
  id: string;
  provider_event_id: string;
  event_type: string;
  status: string;
  outcome: string | null;
  attempts: number;
  duplicate_count: number;
  payment_id: string | null;
  provider_created_at: Date;
  received_at: Date;
  processed_at: Date | null;
}

/**
 * The webhook inbox, read-only, for the dashboard. `last_error` is never
 * selected: the API role has no grant on it, and its raw text is not shown to
 * a merchant. Row-level security scopes the list to the merchant, so events
 * not yet assigned to one (or belonging to another) are invisible.
 */
export function registerWebhookRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.get("/webhooks/inbox", async (request) => {
    const query = parseInput(listQuerySchema, request.query);
    return withMerchantContext(deps.pool, request, "webhooks:read", async (context) => {
      // `id` is a bigint; node-pg returns it as a string. It is selected
      // unaliased so ORDER BY sorts it numerically, not as text.
      const result = await context.client.query<InboxRow>(
        `SELECT id, provider_event_id, event_type, status, outcome, attempts,
                duplicate_count, payment_id, provider_created_at, received_at, processed_at
         FROM webhook_inbox
         WHERE $1::bigint IS NULL OR id < $1::bigint
         ORDER BY id DESC
         LIMIT $2`,
        [query.cursor ?? null, query.limit + 1],
      );
      const page = result.rows.slice(0, query.limit);
      const hasMore = result.rows.length > query.limit;
      return {
        data: page.map((row) => ({
          id: row.id,
          provider_event_id: row.provider_event_id,
          event_type: row.event_type,
          status: row.status,
          outcome: row.outcome,
          attempts: row.attempts,
          duplicate_count: row.duplicate_count,
          payment_id: row.payment_id,
          provider_created_at: row.provider_created_at.toISOString(),
          received_at: row.received_at.toISOString(),
          processed_at: row.processed_at?.toISOString() ?? null,
        })),
        next_cursor: hasMore ? (page.at(-1)?.id ?? null) : null,
      };
    });
  });
}
