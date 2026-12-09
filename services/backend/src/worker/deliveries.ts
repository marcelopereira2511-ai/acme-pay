import type pg from "pg";
import { withTransaction } from "../db/tenant.ts";
import { type SenderOptions, type SendFailure, sendWebhook } from "../deliveries/sender.ts";
import { deriveSigningSecret, webhookHeaders } from "../deliveries/signing.ts";
import { describeError } from "../shared/log-error.ts";
import { backoffSeconds } from "./backoff.ts";

export interface DeliveryOptions {
  /** Most deliveries sent in one run. */
  readonly limit: number;
  /** After this many failed attempts a delivery is set aside as `failed`. */
  readonly maxAttempts: number;
  /** First retry delay; it doubles with every attempt. */
  readonly retryBaseSeconds: number;
  /**
   * How long a run may go on starting new sends. A send already started finishes (it is bounded by
   * the sender's timeout), so a run lasts at most the budget plus one timeout.
   */
  readonly runBudgetMs: number;
  /**
   * How many deliveries a run sends at the same time, each on a connection of its own. A receiver
   * that never answers holds one of them for a timeout, and the others go on.
   */
  readonly concurrency: number;
  /** The key every endpoint's signing secret is derived from. */
  readonly signingKey: string;
  readonly sender: SenderOptions;
}

export interface DeliverySummary {
  /** Deliveries the receiver accepted. */
  delivered: number;
  /** Deliveries that failed and will be tried again. */
  retried: number;
  /** Deliveries that failed for the last time. */
  failed: number;
}

/** Where a failure of ours is reported: a fixed set of fields, never the error object. */
export type DeliveryLog = (detail: Record<string, unknown>, message: string) => void;

/** What is stored, and shown to the merchant, about a failure: one word. */
type Failure =
  | "unreachable"
  | "timeout"
  | "http_status"
  | "redirect"
  | "refused_address"
  | "disabled"
  | "internal";

/**
 * A refused address and a connection that failed are the same word: telling them apart would let a
 * merchant learn which names resolve to private addresses by reading the history of a delivery
 * (ADR 0041). The distinction stays in the sender's own outcome, for the logs.
 */
const STORED_FAILURE: Readonly<Record<SendFailure, Failure>> = {
  blocked_address: "unreachable",
  connection: "unreachable",
  timeout: "timeout",
  http_status: "http_status",
  redirect: "redirect",
  bad_url: "refused_address",
  not_https: "refused_address",
  bad_request: "internal",
};

// The table keeps a status only if it is a real HTTP one. A receiver can answer 600 to 999, which
// the HTTP parser reads: that is a failure, with no status to keep.
const STATUS_FIRST = 100;
const STATUS_LAST = 599;

export function storableStatus(status: number | undefined): number | null {
  return status !== undefined && status >= STATUS_FIRST && status <= STATUS_LAST ? status : null;
}

interface Due {
  id: string;
  body: string;
  attempts: number;
  url: string;
  endpoint_id: string;
  secret_version: number;
  enabled: boolean;
}

type Step = "empty" | keyof DeliverySummary;

interface Sent {
  readonly step: Step;
  /** An endpoint that did not answer in time or could not be reached: left alone for the rest of the run. */
  readonly silent?: string;
}

interface Result {
  readonly delivered: boolean;
  readonly failure?: Failure;
  readonly status?: number;
}

const INTERNAL: Result = { delivered: false, failure: "internal" };

async function attempt(due: Due, options: DeliveryOptions, log?: DeliveryLog): Promise<Result> {
  if (!due.enabled) {
    return { delivered: false, failure: "disabled" };
  }
  try {
    const secret = deriveSigningSecret(options.signingKey, due.endpoint_id, due.secret_version);
    const headers = webhookHeaders({
      secret,
      deliveryId: due.id,
      sentAt: new Date(),
      body: due.body,
    });
    const outcome = await sendWebhook({ url: due.url, body: due.body, headers }, options.sender);
    if (outcome.ok) {
      return { delivered: true, status: outcome.status };
    }
    return {
      delivered: false,
      failure: STORED_FAILURE[outcome.reason],
      ...(outcome.status === undefined ? {} : { status: outcome.status }),
    };
  } catch (error) {
    // A key that cannot sign, or anything else unexpected: a failure of ours, never a crash of the run.
    log?.({ delivery_id: due.id, ...describeError(error) }, "webhook delivery failed unexpectedly");
    return INTERNAL;
  }
}

/**
 * Writes what an attempt came to. The times are the database's: `clock_timestamp()` because the
 * request was made inside this transaction, and `now()` is when it began; the moment of delivery is
 * stamped by a trigger.
 */
async function writeOutcome(
  client: pg.PoolClient,
  due: Due,
  result: Result,
  options: DeliveryOptions,
): Promise<Step> {
  const attempts = due.attempts + 1;
  if (result.delivered) {
    await client.query(
      `UPDATE webhook_deliveries
       SET status = 'delivered', attempts = $2, last_status = $3, last_failure = NULL
       WHERE id = $1`,
      [due.id, attempts, storableStatus(result.status)],
    );
    return "delivered";
  }
  // A disabled endpoint is not tried again: the person turned it off.
  const isLast = attempts >= options.maxAttempts || result.failure === "disabled";
  await client.query(
    `UPDATE webhook_deliveries
     SET status = $2, attempts = $3, last_status = $4, last_failure = $5,
         next_attempt_at = clock_timestamp() + make_interval(secs => $6)
     WHERE id = $1`,
    [
      due.id,
      isLast ? "failed" : "pending",
      attempts,
      storableStatus(result.status),
      result.failure ?? "internal",
      backoffSeconds(options.retryBaseSeconds, attempts),
    ],
  );
  return isLast ? "failed" : "retried";
}

/**
 * Records the outcome, and if the database refuses it, records an internal failure instead: one
 * delivery that cannot be written must not be picked again and again at the head of the queue, and
 * must not stop the ones behind it. If even that fails the database is not working, and the run
 * stops with the error.
 */
async function tryOutcome(
  client: pg.PoolClient,
  due: Due,
  result: Result,
  options: DeliveryOptions,
  log?: DeliveryLog,
): Promise<Step | undefined> {
  await client.query("SAVEPOINT outcome");
  try {
    const step = await writeOutcome(client, due, result, options);
    await client.query("RELEASE SAVEPOINT outcome");
    return step;
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT outcome");
    log?.({ delivery_id: due.id, ...describeError(error) }, "webhook outcome could not be written");
    return undefined;
  }
}

async function recordOutcome(
  client: pg.PoolClient,
  due: Due,
  result: Result,
  options: DeliveryOptions,
  log?: DeliveryLog,
): Promise<Step> {
  const written = await tryOutcome(client, due, result, options, log);
  if (written !== undefined) {
    return written;
  }
  if (result.delivered) {
    // The receiver accepted it. Try once more without the status, the one thing that can be
    // refused, before an accepted delivery is called a failure (and sent again).
    const bare = await tryOutcome(client, due, { delivered: true }, options, log);
    if (bare !== undefined) {
      return bare;
    }
  }
  return writeOutcome(client, due, INTERNAL, options);
}

/**
 * Takes one due delivery and sends it, all in one transaction: the row stays locked while the
 * request is out and the outcome is committed with it, so a delivery is never sent twice by two
 * workers at once (a crash between the request and the commit sends it again: delivery is at least
 * once, and the receiver tells a repeat by its id). SKIP LOCKED lets several run without waiting
 * on each other. The request waits on a merchant's server while it holds the row and a connection,
 * bounded by the timeout.
 */
async function sendNext(
  pool: pg.Pool,
  options: DeliveryOptions,
  dueBy: string,
  silent: readonly string[],
  log?: DeliveryLog,
): Promise<Sent> {
  return withTransaction(pool, async (client) => {
    const found = await client.query<Due>(
      `SELECT d.id, d.body, d.attempts, e.url, e.id AS endpoint_id, e.secret_version, e.enabled
       FROM webhook_deliveries d
       JOIN webhook_endpoints e ON e.id = d.endpoint_id AND e.merchant_id = d.merchant_id
       WHERE d.status = 'pending' AND d.next_attempt_at <= $1::timestamptz
         AND d.endpoint_id <> ALL ($2::uuid[])
       ORDER BY d.next_attempt_at, d.id
       LIMIT 1
       FOR UPDATE OF d SKIP LOCKED`,
      [dueBy, silent],
    );
    const due = found.rows[0];
    if (due === undefined) {
      return { step: "empty" };
    }
    const result = await attempt(due, options, log);
    const step = await recordOutcome(client, due, result, options, log);
    return result.failure === "timeout" || result.failure === "unreachable"
      ? { step, silent: due.endpoint_id }
      : { step };
  });
}

/**
 * Sends the deliveries that are due, oldest first, up to the limit and while the run's time lasts.
 * "Due" is decided once, by the database's clock when the run starts: a delivery that fails during
 * the run is due again later, never in the same run, so one run cannot spend all of a delivery's
 * attempts.
 */
export async function deliverWebhooks(
  pool: pg.Pool,
  options: DeliveryOptions,
  log?: DeliveryLog,
): Promise<DeliverySummary> {
  const summary: DeliverySummary = { delivered: 0, retried: 0, failed: 0 };
  const clock = await pool.query<{ now: string }>("SELECT now()::text AS now");
  const dueBy = clock.rows[0]?.now;
  if (dueBy === undefined) {
    throw new Error("the database did not tell the time");
  }
  const startedAt = performance.now();
  // An endpoint that did not answer in time, or could not be reached, is left alone for the rest of
  // the run: its other deliveries would each wait a timeout too, and the merchants behind them
  // would wait for all of it. Its deliveries are due again at their backoff, or in the next run.
  const silent = new Set<string>();
  let started = 0;
  const lane = async (): Promise<void> => {
    while (started < options.limit && performance.now() - startedAt < options.runBudgetMs) {
      started += 1;
      const sent = await sendNext(pool, options, dueBy, [...silent], log);
      if (sent.step === "empty") {
        started -= 1;
        return;
      }
      summary[sent.step] += 1;
      if (sent.silent !== undefined) {
        silent.add(sent.silent);
      }
    }
  };
  await Promise.all(Array.from({ length: options.concurrency }, lane));
  return summary;
}
