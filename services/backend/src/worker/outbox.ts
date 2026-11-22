import type pg from "pg";
import { withTransaction } from "../db/tenant.ts";
import { backoffSeconds } from "./backoff.ts";

const MAX_ERROR_LENGTH = 500;

/** An event as it leaves the system. */
export interface OutboxEvent {
  /**
   * Unique and increasing. Within one aggregate (one payment or one refund)
   * later events have a higher id and are published in id order, so a consumer
   * may drop a message it has already seen and keep per-aggregate order by it.
   * Across aggregates the ids interleave and carry no ordering.
   */
  readonly id: string;
  readonly type: string;
  readonly merchantId: string;
  readonly aggregateType: "payment" | "refund";
  readonly aggregateId: string;
  readonly createdAt: Date;
  readonly payload: unknown;
}

/** Where events go. Pub/Sub in the stack; a recording fake in tests. */
export interface EventPublisher {
  /** Resolves once the event is accepted, rejects otherwise. */
  publish(event: OutboxEvent): Promise<void>;
}

export interface OutboxOptions {
  readonly limit: number;
  readonly retryBaseSeconds: number;
}

export interface OutboxSummary {
  published: number;
  /** Events the publisher did not accept; they stay queued. */
  failed: number;
}

interface OutboxRow {
  id: string;
  merchant_id: string;
  event_type: string;
  aggregate_type: "payment" | "refund";
  aggregate_id: string;
  payload: unknown;
  created_at: Date;
  attempts: number;
}

type Step = "empty" | keyof OutboxSummary;

/**
 * Publishes one queued event and marks it published, holding the row locked
 * in between so no other worker publishes the same one meanwhile.
 *
 * Within one aggregate events go out in id order: a row is skipped while an
 * earlier unpublished one for the same aggregate exists, so a later status can
 * never be published before an earlier one, even after a failed publish has
 * pushed the earlier one's next attempt out.
 *
 * Delivery is at least once: if the publish succeeds and the commit that
 * records it does not, the event is published again later, with the same id.
 * An event is never lost and never invented, but a consumer must be ready to
 * see one twice.
 */
async function publishNext(
  pool: pg.Pool,
  publisher: EventPublisher,
  options: OutboxOptions,
  dueBy: string,
): Promise<Step> {
  return withTransaction(pool, async (client) => {
    const due = await client.query<OutboxRow>(
      `SELECT id, merchant_id, event_type, aggregate_type, aggregate_id, payload, created_at, attempts
       FROM outbox_events AS due
       WHERE published_at IS NULL AND next_attempt_at <= $1::timestamptz
         AND NOT EXISTS (
           SELECT 1 FROM outbox_events AS earlier
           WHERE earlier.aggregate_id = due.aggregate_id
             AND earlier.published_at IS NULL
             AND earlier.id < due.id
         )
       ORDER BY id
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
      [dueBy],
    );
    const row = due.rows[0];
    if (row === undefined) {
      return "empty";
    }
    try {
      await publisher.publish({
        id: row.id,
        type: row.event_type,
        merchantId: row.merchant_id,
        aggregateType: row.aggregate_type,
        aggregateId: row.aggregate_id,
        createdAt: row.created_at,
        payload: row.payload,
      });
    } catch (error) {
      // Never given up on: an event that cannot be published keeps its place
      // in the queue and is tried again, less and less often.
      const attempts = row.attempts + 1;
      const message = error instanceof Error ? error.message : "unknown error";
      await client.query(
        `UPDATE outbox_events
         SET attempts = $2, last_error = $3, next_attempt_at = now() + make_interval(secs => $4)
         WHERE id = $1`,
        [
          row.id,
          attempts,
          message.slice(0, MAX_ERROR_LENGTH),
          backoffSeconds(options.retryBaseSeconds, attempts),
        ],
      );
      return "failed";
    }
    await client.query(
      `UPDATE outbox_events SET published_at = now(), attempts = attempts + 1, last_error = NULL
       WHERE id = $1`,
      [row.id],
    );
    return "published";
  });
}

/**
 * Publishes queued events in the order they were written, up to the limit.
 * Stops at the first failure: the publisher is probably down, and going on
 * would only push every other event's next attempt further away.
 */
export async function publishOutbox(
  pool: pg.Pool,
  publisher: EventPublisher,
  options: OutboxOptions,
): Promise<OutboxSummary> {
  const summary: OutboxSummary = { published: 0, failed: 0 };
  const clock = await pool.query<{ now: string }>("SELECT now()::text AS now");
  const dueBy = clock.rows[0]?.now;
  if (dueBy === undefined) {
    throw new Error("the database did not tell the time");
  }
  for (let handled = 0; handled < options.limit; handled += 1) {
    const step = await publishNext(pool, publisher, options, dueBy);
    if (step === "empty") {
      break;
    }
    summary[step] += 1;
    if (step === "failed") {
      break;
    }
  }
  return summary;
}
