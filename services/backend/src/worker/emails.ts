import type pg from "pg";
import { withTransaction } from "../db/tenant.ts";
import { describeError } from "../shared/log-error.ts";
import { backoffSeconds } from "./backoff.ts";

/** What a sender is asked to send: who, about what, and nothing the person wrote. */
export interface EmailMessage {
  readonly id: string;
  readonly kind: string;
  /** What it is about: a payment's id, a merchant's id, an endpoint's id. */
  readonly ref: string;
  readonly merchantId: string;
  /** The identity provider's id for the person; a real sender asks it for the address. */
  readonly userId: string;
}

/** `sent` went to the person; `logged` was written to the log and went to nobody. */
export type EmailOutcome = "sent" | "logged";

export type EmailLog = (detail: Record<string, unknown>, message: string) => void;

/**
 * The seam to a mail provider (ADR 0042). None is configured: the sender that exists writes the
 * message to the log and says `logged`, so the outbox never claims an e-mail that went to nobody.
 * A real sender would resolve the address from `userId` at the identity provider and return `sent`;
 * one that throws, or does not answer within the send timeout, is retried. Delivery is at least once:
 * a worker that dies after the provider took the message and before the outcome is committed sends
 * it again, so a real sender passes `message.id` to the provider as an idempotency key.
 */
export interface EmailSender {
  send(message: EmailMessage, log: EmailLog): Promise<EmailOutcome>;
}

/** The sender for a stack with no mail provider: kind and id in the log, no address, no text. */
export function createLogSender(): EmailSender {
  return {
    async send(message, log) {
      log(
        { email_id: message.id, kind: message.kind },
        "e-mail not sent: no mail provider is configured",
      );
      return "logged";
    },
  };
}

export interface EmailOptions {
  /** Most e-mails handled in one run. */
  readonly limit: number;
  /** After this many failed attempts an e-mail is set aside as `failed`. */
  readonly maxAttempts: number;
  /** First retry delay; it doubles with every attempt. */
  readonly retryBaseSeconds: number;
  /** How long a run may go on starting new sends. */
  readonly runBudgetMs: number;
  /** How long one send may take. The row stays locked while it does, so it is bounded. */
  readonly sendTimeoutMs: number;
  readonly sender: EmailSender;
}

export interface EmailSummary {
  /** E-mails the provider took. */
  sent: number;
  /** E-mails written to the log, no provider being configured. */
  logged: number;
  /** E-mails that failed and will be tried again. */
  retried: number;
  /** E-mails that failed for the last time. */
  failed: number;
}

type Step = "empty" | keyof EmailSummary;

interface Due {
  id: string;
  attempts: number;
  kind: string;
  ref: string;
  merchant_id: string;
  user_id: string;
}

/**
 * Takes one due e-mail and sends it, all in one transaction: the row stays locked while the sender
 * works and the outcome is committed with it, so an e-mail is never sent twice at once. A failure of
 * the sender is a failed attempt, with a backoff, and the e-mail is set aside after the last one.
 */
async function sendNext(
  pool: pg.Pool,
  options: EmailOptions,
  dueBy: string,
  log: EmailLog,
): Promise<Step> {
  return withTransaction(pool, async (client) => {
    const found = await client.query<Due>(
      `SELECT o.id, o.attempts, n.kind, n.ref, n.merchant_id, n.user_id
       FROM email_outbox o
       JOIN notifications n ON n.id = o.notification_id
       WHERE o.status = 'pending' AND o.next_attempt_at <= $1::timestamptz
       ORDER BY o.next_attempt_at, o.id
       LIMIT 1
       FOR UPDATE OF o SKIP LOCKED`,
      [dueBy],
    );
    const due = found.rows[0];
    if (due === undefined) {
      return "empty";
    }
    let outcome: EmailOutcome;
    try {
      outcome = await sendWithin(options, due, log);
    } catch (error) {
      log({ email_id: due.id, ...describeError(error) }, "e-mail could not be sent");
      const attempts = due.attempts + 1;
      const isLast = attempts >= options.maxAttempts;
      await client.query(
        `UPDATE email_outbox
         SET status = $2, attempts = $3, next_attempt_at = clock_timestamp() + make_interval(secs => $4)
         WHERE id = $1`,
        [
          due.id,
          isLast ? "failed" : "pending",
          attempts,
          backoffSeconds(options.retryBaseSeconds, attempts),
        ],
      );
      return isLast ? "failed" : "retried";
    }
    // Outside the try: a failure to write the outcome is the database's, not a failed send.
    await client.query("UPDATE email_outbox SET status = $2, attempts = $3 WHERE id = $1", [
      due.id,
      outcome,
      due.attempts + 1,
    ]);
    return outcome;
  });
}

/** The sender's answer, or a rejection if it does not give one in time. */
async function sendWithin(options: EmailOptions, due: Due, log: EmailLog): Promise<EmailOutcome> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error("the e-mail sender did not answer in time")),
      options.sendTimeoutMs,
    );
  });
  try {
    return await Promise.race([
      options.sender.send(
        {
          id: due.id,
          kind: due.kind,
          ref: due.ref,
          merchantId: due.merchant_id,
          userId: due.user_id,
        },
        log,
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends the e-mails that are due, oldest first, up to the limit and while the run's time lasts.
 * "Due" is decided once, by the database's clock when the run starts, so an e-mail that fails
 * during the run is tried again later, never in the same run.
 */
export async function sendEmails(
  pool: pg.Pool,
  options: EmailOptions,
  log: EmailLog = () => {},
): Promise<EmailSummary> {
  const summary: EmailSummary = { sent: 0, logged: 0, retried: 0, failed: 0 };
  const clock = await pool.query<{ now: string }>("SELECT now()::text AS now");
  const dueBy = clock.rows[0]?.now;
  if (dueBy === undefined) {
    throw new Error("the database did not tell the time");
  }
  const startedAt = performance.now();
  for (let handled = 0; handled < options.limit; handled += 1) {
    if (performance.now() - startedAt >= options.runBudgetMs) {
      break;
    }
    const step = await sendNext(pool, options, dueBy, log);
    if (step === "empty") {
      break;
    }
    summary[step] += 1;
  }
  return summary;
}
