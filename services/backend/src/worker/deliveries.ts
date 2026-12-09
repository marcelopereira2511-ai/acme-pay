import type pg from "pg";
import { withTransaction } from "../db/tenant.ts";
import { type SenderOptions, type SendFailure, sendWebhook } from "../deliveries/sender.ts";
import { deriveSigningSecret, webhookHeaders } from "../deliveries/signing.ts";
import { backoffSeconds } from "./backoff.ts";

export interface DeliveryOptions {
  /** Most deliveries sent in one run. */
  readonly limit: number;
  /** After this many failed attempts a delivery is set aside as `failed`. */
  readonly maxAttempts: number;
  /** First retry delay; it doubles with every attempt. */
  readonly retryBaseSeconds: number;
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

interface Result {
  readonly delivered: boolean;
  readonly failure?: Failure;
  readonly status?: number;
}

async function attempt(due: Due, options: DeliveryOptions): Promise<Result> {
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
  } catch {
    // A key that cannot sign, or anything else unexpected: a failure of ours, never a crash of the run.
    return { delivered: false, failure: "internal" };
  }
}

/**
 * Takes one due delivery and sends it, all in one transaction: the row stays locked while the
 * request is out and the outcome is committed with it, so a delivery is never sent twice by two
 * workers at once. SKIP LOCKED lets several run without waiting on each other. The request waits
 * on a merchant's server while it holds the row and a connection, bounded by the timeout.
 */
async function sendNext(pool: pg.Pool, options: DeliveryOptions, dueBy: string): Promise<Step> {
  return withTransaction(pool, async (client) => {
    const found = await client.query<Due>(
      `SELECT d.id, d.body, d.attempts, e.url, e.id AS endpoint_id, e.secret_version, e.enabled
       FROM webhook_deliveries d
       JOIN webhook_endpoints e ON e.id = d.endpoint_id AND e.merchant_id = d.merchant_id
       WHERE d.status = 'pending' AND d.next_attempt_at <= $1::timestamptz
       ORDER BY d.next_attempt_at, d.id
       LIMIT 1
       FOR UPDATE OF d SKIP LOCKED`,
      [dueBy],
    );
    const due = found.rows[0];
    if (due === undefined) {
      return "empty";
    }
    const result = await attempt(due, options);
    const attempts = due.attempts + 1;
    if (result.delivered) {
      await client.query(
        `UPDATE webhook_deliveries
         SET status = 'delivered', attempts = $2, last_status = $3, last_failure = NULL,
             delivered_at = now()
         WHERE id = $1`,
        [due.id, attempts, result.status ?? null],
      );
      return "delivered";
    }
    // A disabled endpoint is not tried again: the person turned it off.
    const isLast = attempts >= options.maxAttempts || result.failure === "disabled";
    await client.query(
      `UPDATE webhook_deliveries
       SET status = $2, attempts = $3, last_status = $4, last_failure = $5,
           next_attempt_at = now() + make_interval(secs => $6)
       WHERE id = $1`,
      [
        due.id,
        isLast ? "failed" : "pending",
        attempts,
        result.status ?? null,
        result.failure ?? "internal",
        backoffSeconds(options.retryBaseSeconds, attempts),
      ],
    );
    return isLast ? "failed" : "retried";
  });
}

/**
 * Sends the deliveries that are due, oldest first, up to the limit. "Due" is decided once, by the
 * database's clock when the run starts: a delivery that fails during the run is due again later,
 * never in the same run, so one run cannot spend all of a delivery's attempts.
 */
export async function deliverWebhooks(
  pool: pg.Pool,
  options: DeliveryOptions,
): Promise<DeliverySummary> {
  const summary: DeliverySummary = { delivered: 0, retried: 0, failed: 0 };
  const clock = await pool.query<{ now: string }>("SELECT now()::text AS now");
  const dueBy = clock.rows[0]?.now;
  if (dueBy === undefined) {
    throw new Error("the database did not tell the time");
  }
  for (let sent = 0; sent < options.limit; sent += 1) {
    const step = await sendNext(pool, options, dueBy);
    if (step === "empty") {
      break;
    }
    summary[step] += 1;
  }
  return summary;
}
