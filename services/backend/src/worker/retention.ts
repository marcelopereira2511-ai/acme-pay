import type pg from "pg";
import { withTransaction } from "../db/tenant.ts";

/**
 * How long each kind of data is kept (ADR 0016). The same numbers are in
 * migration 0005's row-level security policies, and those are what enforce
 * them: they let the worker delete a row only once it is that old. These
 * constants only choose which rows to try. A period too short here is stopped
 * by the database, but then the job keeps picking the same refused rows and
 * stops making progress; a period too long here just deletes later. A test
 * compares these numbers with the policies so neither can happen quietly.
 */
export const RETENTION = {
  idempotencyKeyDays: 30,
  /** A webhook that was processed or ignored, counted from when it was. */
  webhookProcessedDays: 90,
  /** A webhook set aside as failed, counted from its receipt. */
  webhookFailedDays: 180,
  /** An outbox event, counted from when it was published. */
  outboxPublishedDays: 30,
  /** A webhook delivery that is done (delivered or set aside), counted from when it was made. */
  webhookDeliveryDays: 30,
  /** A notification, read or not, counted from when it was made (ADR 0042). */
  notificationDays: 90,
  /** An e-mail that is done (sent, logged or set aside), counted from when it was queued. */
  emailOutboxDays: 30,
  auditYears: 5,
  /** An unlinked terms acceptance or consent, counted from the erasure (ADR 0017). */
  unlinkedProofYears: 3,
  /**
   * The marker of an erased account, counted from its date (the day of the
   * erasure, truncated). Eight, so that it lasts at least seven days from the
   * erasure itself, longer than any token the identity provider can issue
   * (threat model F18, migration 0007).
   */
  erasedAccountDays: 8,
} as const;

/**
 * Batches one run deletes from a table before it stops, so one run is bounded
 * and a backlog is worked off over a few runs. Each batch is its own
 * transaction, so locks are short.
 */
export const MAX_BATCHES_PER_RUN = 10;

export interface RetentionOptions {
  /** Most rows deleted from a table in one batch. */
  readonly limit: number;
}

type Table =
  | "idempotency_keys"
  | "webhook_inbox"
  | "outbox_events"
  | "webhook_deliveries"
  | "notifications"
  | "email_outbox"
  | "audit_log"
  | "unlinked_proofs"
  | "erased_accounts";

/** How many rows one run deleted from each table, and the tables that failed. */
export type RetentionSummary = Record<Table, number> & { failed: Table[] };

export type RetentionLog = (detail: Record<string, unknown>, message: string) => void;

interface Delete {
  readonly sql: string;
  readonly params: readonly number[];
}

/**
 * One table's DELETE. The rows to try are chosen in a subquery so a batch is
 * bounded, and ordered by the indexed column so the run reads the rows that are
 * due, not the whole table. The webhook query repeats `received_at` as a bound
 * so its partial index can be used: a webhook is never processed before it is
 * received, so that bound never excludes a row the other conditions allow.
 */
const DELETES: Readonly<Record<Table, Delete>> = {
  idempotency_keys: {
    sql: `DELETE FROM idempotency_keys
          WHERE (merchant_id, key) IN (
            SELECT merchant_id, key FROM idempotency_keys
            WHERE created_at < now() - make_interval(days => $2)
            ORDER BY created_at LIMIT $1)`,
    params: [RETENTION.idempotencyKeyDays],
  },
  webhook_inbox: {
    sql: `DELETE FROM webhook_inbox
          WHERE id IN (
            SELECT id FROM webhook_inbox
            WHERE status <> 'received'
              AND received_at < now() - make_interval(days => $2)
              AND ((status IN ('processed', 'ignored')
                      AND coalesce(processed_at, received_at) < now() - make_interval(days => $2))
                   OR (status = 'failed' AND received_at < now() - make_interval(days => $3)))
            ORDER BY received_at LIMIT $1)`,
    params: [RETENTION.webhookProcessedDays, RETENTION.webhookFailedDays],
  },
  outbox_events: {
    sql: `DELETE FROM outbox_events
          WHERE id IN (
            SELECT id FROM outbox_events
            WHERE published_at IS NOT NULL
              AND published_at < now() - make_interval(days => $2)
            ORDER BY published_at LIMIT $1)`,
    params: [RETENTION.outboxPublishedDays],
  },
  webhook_deliveries: {
    sql: `DELETE FROM webhook_deliveries
          WHERE id IN (
            SELECT id FROM webhook_deliveries
            WHERE status <> 'pending'
              AND created_at < now() - make_interval(days => $2)
            ORDER BY created_at LIMIT $1)`,
    params: [RETENTION.webhookDeliveryDays],
  },
  notifications: {
    sql: `DELETE FROM notifications
          WHERE id IN (
            SELECT id FROM notifications
            WHERE created_at < now() - make_interval(days => $2)
            ORDER BY created_at LIMIT $1)`,
    params: [RETENTION.notificationDays],
  },
  email_outbox: {
    sql: `DELETE FROM email_outbox
          WHERE id IN (
            SELECT id FROM email_outbox
            WHERE status <> 'pending'
              AND created_at < now() - make_interval(days => $2)
            ORDER BY created_at LIMIT $1)`,
    params: [RETENTION.emailOutboxDays],
  },
  audit_log: {
    sql: `DELETE FROM audit_log
          WHERE id IN (
            SELECT id FROM audit_log
            WHERE occurred_at < now() - make_interval(years => $2)
            ORDER BY occurred_at LIMIT $1)`,
    params: [RETENTION.auditYears],
  },
  unlinked_proofs: {
    sql: `DELETE FROM unlinked_proofs
          WHERE id IN (
            SELECT id FROM unlinked_proofs
            WHERE erased_at < now() - make_interval(years => $2)
            ORDER BY erased_at LIMIT $1)`,
    params: [RETENTION.unlinkedProofYears],
  },
  erased_accounts: {
    sql: `DELETE FROM erased_accounts
          WHERE user_id IN (
            SELECT user_id FROM erased_accounts
            WHERE erased_at < now() - make_interval(days => $2)
            ORDER BY erased_at LIMIT $1)`,
    params: [RETENTION.erasedAccountDays],
  },
};

const TABLES = Object.keys(DELETES) as Table[];

/** Another run holds this table's lock. */
const BUSY = "busy";

/**
 * One batch for one table, in a transaction of its own. A run that finds the
 * table's advisory lock taken backs off instead of waiting: two runs at once
 * would pick the same rows and the second would only wait for the first.
 */
async function deleteBatch(
  pool: pg.Pool,
  table: Table,
  limit: number,
): Promise<number | typeof BUSY> {
  return withTransaction(pool, async (client) => {
    const lock = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked",
      [`retention:${table}`],
    );
    if (lock.rows[0]?.locked !== true) {
      return BUSY;
    }
    const { sql, params } = DELETES[table];
    const result = await client.query(sql, [limit, ...params]);
    return result.rowCount ?? 0;
  });
}

/**
 * Deletes what has outlived its retention period: up to MAX_BATCHES_PER_RUN
 * batches per table, stopping at the first batch that is not full. A table that
 * fails is reported and the others still run, so one that never works (a
 * timeout, say) cannot keep the rest from ever being cleaned. What it deleted
 * is reported as counts only; the log gets the table and the database's error
 * code, never anything about a row.
 */
export async function applyRetention(
  pool: pg.Pool,
  options: RetentionOptions,
  log: RetentionLog = () => {},
): Promise<RetentionSummary> {
  const summary: RetentionSummary = {
    idempotency_keys: 0,
    webhook_inbox: 0,
    outbox_events: 0,
    webhook_deliveries: 0,
    notifications: 0,
    email_outbox: 0,
    audit_log: 0,
    unlinked_proofs: 0,
    erased_accounts: 0,
    failed: [],
  };
  for (const table of TABLES) {
    try {
      for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch += 1) {
        const deleted = await deleteBatch(pool, table, options.limit);
        if (deleted === BUSY) {
          break;
        }
        summary[table] += deleted;
        if (deleted < options.limit) {
          break;
        }
      }
    } catch (error) {
      summary.failed.push(table);
      const code = (error as { code?: unknown }).code;
      log({ table, code: typeof code === "string" ? code : undefined }, "retention failed");
    }
  }
  return summary;
}
