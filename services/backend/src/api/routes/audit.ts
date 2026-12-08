import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HttpError } from "../../shared/errors.ts";
import { parseInput } from "../../shared/validation.ts";
import { withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const MAX_CURSOR_LENGTH = 255;
const MAX_ACTION_LENGTH = 100;
const HTTP_BAD_REQUEST = 400;

// bigint's maximum: an id above it would make Postgres raise instead of answering.
const MAX_BIGINT = 9223372036854775807n;

// An action is written `noun.verb_in_the_past`, as every entry the API makes is.
const ACTION_SHAPE = /^[a-z][a-z_]*\.[a-z][a-z_]*$/;

// Strict, as every query: the merchant comes from the session, never from the query, and
// the only filter is the action.
const listQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
  action: z.string().max(MAX_ACTION_LENGTH).regex(ACTION_SHAPE).optional(),
});

// The position of the last entry of a page: its time to the microsecond, as Postgres printed
// it, and its id (entries can share a moment). Opaque to clients.
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const cursorSchema = z.tuple([
  z
    .string()
    .regex(CURSOR_TIME)
    .refine((value) => !Number.isNaN(Date.parse(`${value}Z`))),
  z
    .string()
    .regex(/^\d{1,19}$/)
    .refine((value) => BigInt(value) <= MAX_BIGINT),
]);

function decodeCursor(cursor: string | undefined): [string, string] | undefined {
  if (cursor === undefined) {
    return undefined;
  }
  try {
    const decoded: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    return cursorSchema.parse(decoded);
  } catch {
    throw new HttpError(HTTP_BAD_REQUEST, "validation_error", "Invalid request: cursor");
  }
}

function encodeCursor(row: { cursor_time: string; id: string }): string {
  return Buffer.from(JSON.stringify([row.cursor_time, row.id])).toString("base64url");
}

interface AuditRow {
  id: string;
  actor_user_id: string;
  action: string;
  target: string | null;
  detail: Record<string, unknown>;
  trace_id: string | null;
  occurred_at: Date;
  cursor_time: string;
}

/**
 * The merchant's audit log, read-only, for an owner or an admin. It says
 * `WHERE merchant_id = ...` itself and does not lean on row-level security: the policies
 * that let a person read their own actions for the export are about a person, not a
 * merchant (migration 0006), and would show this person's entries of other merchants.
 */
export function registerAuditRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.get("/audit", async (request) => {
    const query = parseInput(listQuerySchema, request.query);
    const after = decodeCursor(query.cursor);
    return withMerchantContext(deps.pool, request, "audit:read", async (context) => {
      const result = await context.client.query<AuditRow>(
        `SELECT id::text AS id, actor_user_id, action, target, detail, trace_id, occurred_at,
                to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS cursor_time
         FROM audit_log
         WHERE merchant_id = $1
           AND ($2::text IS NULL
                OR (occurred_at, id) < (($2::text || '+00')::timestamptz, $3::bigint))
           AND ($4::text IS NULL OR action = $4::text)
         ORDER BY occurred_at DESC, id DESC
         LIMIT $5`,
        [
          context.merchantId,
          after?.[0] ?? null,
          after?.[1] ?? null,
          query.action ?? null,
          query.limit + 1,
        ],
      );
      const page = result.rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        data: page.map((row) => ({
          id: row.id,
          actor_user_id: row.actor_user_id,
          action: row.action,
          target: row.target,
          detail: row.detail,
          trace_id: row.trace_id,
          occurred_at: row.occurred_at.toISOString(),
        })),
        next_cursor:
          result.rows.length > query.limit && last !== undefined ? encodeCursor(last) : null,
      };
    });
  });
}
