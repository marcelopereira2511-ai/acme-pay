import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HttpError, notFound } from "../../shared/errors.ts";
import { parseInput } from "../../shared/validation.ts";
import { withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

// bigint's maximum: a cursor above it would make Postgres raise rather than
// return an empty page, so it is rejected as a bad request here instead.
const MAX_BIGINT = 9223372036854775807n;

const HTTP_CONFLICT = 409;

// An inbox id as text: node-pg returns the bigint as a string and the API hands it out the same way.
// One check, not a pattern followed by a second one: Zod runs every check even after one failed,
// and `BigInt("abc")` throws, which would be a 500 for an id that is only badly written.
const inboxId = z
  .string()
  .refine((value) => /^\d{1,19}$/.test(value) && BigInt(value) <= MAX_BIGINT);

// The inbox is keyset-paginated on its monotonic id, newest first. The cursor
// is the id of the last row seen, kept opaque to the client as a plain string.
const listQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  cursor: inboxId.optional(),
});

const retryParamsSchema = z.strictObject({ id: inboxId });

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
 * The webhook inbox for the dashboard: a list, and the one thing a person can do to a row, which is
 * to send a failed event back to the worker (ADR 0039). `last_error` is never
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

  app.post("/webhooks/inbox/:id/retry", async (request) => {
    const { id } = parseInput(retryParamsSchema, request.params);
    return withMerchantContext(deps.pool, request, "webhooks:retry", async (context) => {
      // One statement decides: only a failed row of this merchant matches, and of two people asking
      // at once the second waits for the first's row lock and then finds it is no longer failed.
      // The worker takes it from here: the trigger makes it due now, and the database allows nothing
      // more than this (migration 0016).
      const queued = await context.client.query<{ provider_event_id: string; attempts: number }>(
        `UPDATE webhook_inbox SET status = 'received'
         WHERE id = $1 AND status = 'failed'
         RETURNING provider_event_id, attempts`,
        [id],
      );
      const row = queued.rows[0];
      if (row === undefined) {
        // Invisible (another merchant's, or none) is not found; visible but not failed is a conflict.
        const visible = await context.client.query("SELECT 1 FROM webhook_inbox WHERE id = $1", [
          id,
        ]);
        throw visible.rowCount === 1
          ? new HttpError(HTTP_CONFLICT, "not_failed", "Only a failed event can be retried")
          : notFound();
      }
      // Written in the same transaction: there is no retry without its audit record.
      await context.client.query(
        `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, detail, trace_id)
         VALUES ($1, $2, 'webhook.retried', $3, $4, $5)`,
        [
          context.merchantId,
          context.identity.userId,
          id,
          JSON.stringify({ event_id: row.provider_event_id, attempts: row.attempts }),
          context.traceId,
        ],
      );
      return { data: { id, status: "received" } };
    });
  });
}
