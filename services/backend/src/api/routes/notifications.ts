import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { notFound } from "../../shared/errors.ts";
import { parseInput } from "../../shared/validation.ts";
import { withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";
import { createKeysetCursor } from "../keyset-cursor.ts";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const MAX_CURSOR_LENGTH = 255;
/** The count of unread is shown up to this: "99+" says as much as a hundred and one. */
const MAX_UNREAD_COUNTED = 100;
const MAX_BIGINT = 9223372036854775807n;

// A bigint id as text: above its maximum Postgres would raise instead of answering. One check, not
// a pattern followed by a second one: Zod runs every check even after one failed, and
// `BigInt("abc")` throws, which would be a 500 for an id that is only badly written.
const notificationId = z
  .string()
  .refine((value) => /^\d{1,19}$/.test(value) && BigInt(value) <= MAX_BIGINT);

const listQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
});

const idParams = z.strictObject({ id: notificationId });

const cursors = createKeysetCursor(notificationId);

interface NotificationRow {
  id: string;
  kind: string;
  ref: string;
  created_at: Date;
  read_at: Date | null;
  cursor_time: string;
}

/**
 * What the signed-in person was told of, for the merchant they act for (ADR 0042): a kind and the
 * id of what it is about, never a sentence, which the dashboard words. Everyone reads their own and
 * only their own: the row-level policy says so, and each query says it too.
 */
export function registerNotificationRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.get("/notifications", async (request) => {
    const query = parseInput(listQuerySchema, request.query);
    const after = cursors.decode(query.cursor);
    return withMerchantContext(deps.pool, request, "notifications:read", async (context) => {
      const result = await context.client.query<NotificationRow>(
        `SELECT id::text AS id, kind, ref, created_at, read_at,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS cursor_time
         FROM notifications
         WHERE user_id = $1 AND merchant_id = $2
           AND ($3::text IS NULL
                OR (created_at, id) < (($3::text || '+00')::timestamptz, $4::bigint))
         ORDER BY created_at DESC, id DESC
         LIMIT $5`,
        [
          context.identity.userId,
          context.merchantId,
          after?.[0] ?? null,
          after?.[1] ?? null,
          query.limit + 1,
        ],
      );
      const page = result.rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        data: page.map((row) => ({
          id: row.id,
          kind: row.kind,
          ref: row.ref,
          created_at: row.created_at.toISOString(),
          read_at: row.read_at?.toISOString() ?? null,
        })),
        next_cursor:
          result.rows.length > query.limit && last !== undefined ? cursors.encode(last) : null,
      };
    });
  });

  app.get("/notifications/unread", async (request) =>
    withMerchantContext(deps.pool, request, "notifications:read", async (context) => {
      const result = await context.client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM (
           SELECT 1 FROM notifications
           WHERE user_id = $1 AND merchant_id = $2 AND read_at IS NULL
           LIMIT $3) AS unread`,
        [context.identity.userId, context.merchantId, MAX_UNREAD_COUNTED],
      );
      return { data: { count: Number(result.rows[0]?.count ?? 0) } };
    }),
  );

  app.post("/notifications/read-all", async (request) =>
    withMerchantContext(deps.pool, request, "notifications:read", async (context) => {
      // The database stamps the time, and a notification already read keeps its own.
      const result = await context.client.query(
        `UPDATE notifications SET read_at = now()
         WHERE user_id = $1 AND merchant_id = $2 AND read_at IS NULL`,
        [context.identity.userId, context.merchantId],
      );
      return { data: { read: result.rowCount ?? 0 } };
    }),
  );

  app.post("/notifications/:id/read", async (request) => {
    const { id } = parseInput(idParams, request.params);
    return withMerchantContext(deps.pool, request, "notifications:read", async (context) => {
      const result = await context.client.query(
        `UPDATE notifications SET read_at = now()
         WHERE id = $1 AND user_id = $2 AND merchant_id = $3`,
        [id, context.identity.userId, context.merchantId],
      );
      if (result.rowCount !== 1) {
        throw notFound();
      }
      return { data: { id } };
    });
  });
}
