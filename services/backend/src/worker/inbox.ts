import type pg from "pg";
import { z } from "zod";
import { setMerchantScope, withTransaction } from "../db/tenant.ts";
import { applyDisputeStatus } from "../disputes/sync.ts";
import {
  type PaymentProvider,
  type ProviderDispute,
  type ProviderPayment,
  type ProviderRefund,
  ProviderRejectedError,
} from "../payments/provider.ts";
import {
  readDispute,
  readRefund,
  readSession,
  refundToProviderRefund,
  sessionToPayment,
} from "../payments/stripe-shapes.ts";
import { applyProviderStatus } from "../payments/sync.ts";
import { applyRefundStatus } from "../refunds/sync.ts";
import { HttpError } from "../shared/errors.ts";
import { backoffSeconds } from "./backoff.ts";

const MAX_ERROR_LENGTH = 500;

const SESSION_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
];
const ASYNC_FAILED = "checkout.session.async_payment_failed";
const REFUND_EVENTS = ["refund.created", "refund.updated", "refund.failed"];
const DISPUTE_EVENTS = [
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
  "charge.dispute.funds_withdrawn",
  "charge.dispute.funds_reinstated",
];

export interface InboxOptions {
  /** Most events handled in one run. */
  readonly limit: number;
  /** After this many failed attempts an event is set aside as `failed`. */
  readonly maxAttempts: number;
  /** First retry delay; it doubles with every attempt. */
  readonly retryBaseSeconds: number;
}

export interface InboxSummary {
  /** Events acted on, whether or not they changed anything. */
  processed: number;
  /** Events there was nothing to do for. */
  ignored: number;
  /** Events that failed and will be tried again. */
  retried: number;
  /** Events that failed for the last time. */
  failed: number;
}

interface InboxRow {
  id: string;
  event_type: string;
  payload: { object?: unknown };
  attempts: number;
}

/** What handling an event came to. */
interface Handled {
  readonly status: "processed" | "ignored";
  /** A short, fixed reason shown in the inbox. */
  readonly outcome: string;
  readonly merchantId?: string;
  readonly paymentId?: string;
}

interface Located {
  readonly merchantId: string;
  readonly paymentId: string;
}

/**
 * A failure that came after the event's payment (and so its merchant) had been found. The failed
 * row is written with them, so the merchant it belongs to can see it and send it back (ADR 0039).
 * An event that failed before it could be tied to a payment stays unattributed: nobody but the
 * operator of the platform can see it.
 */
class FailedAt extends Error {
  override readonly name = "FailedAt";
  readonly located: Located;

  constructor(located: Located, cause: unknown) {
    super(cause instanceof Error ? cause.message : "unknown error", { cause });
    this.located = located;
  }
}

async function locating<Result>(located: Located, work: () => Promise<Result>): Promise<Result> {
  try {
    return await work();
  } catch (error) {
    throw new FailedAt(located, error);
  }
}

/** The event cannot be handled yet, and may be later. */
class NotYet extends Error {
  override readonly name = "NotYet";
}

const uuid = z.uuid();

const HTTP_BAD_GATEWAY = 502;
/** The outcome shown in the inbox when the provider does not back an event up. */
const NOT_CONFIRMED = "not_confirmed_by_provider";

function providerMismatch(): HttpError {
  return new HttpError(HTTP_BAD_GATEWAY, "provider_mismatch", "Provider data does not match");
}

// The statuses of a session that close it for good. A payment that is booked as
// expired can no longer be paid, so a forged one would leave a customer's real
// payment unbooked, which is as bad as booking one nobody made.
const CONFIRMED_SESSION_STATUSES = ["paid", "expired"];

/**
 * Asks the provider about a payment an event says was paid or expired, and
 * answers with what the provider says. The event row is written by the
 * internet-facing receiver's role, so a forged row (a leaked signing secret, or
 * that role taken over) must not be able to book money, or to close a payment
 * that is still open (threat model F13, ADR 0018).
 *
 * `undefined`: the provider does not confirm it. A provider that cannot be
 * reached throws, and the event is retried later like any other failure.
 */
async function confirmSession(
  provider: PaymentProvider,
  reported: ProviderPayment,
): Promise<ProviderPayment | undefined> {
  const fetched = await provider.getPayment(reported.id).catch((error: unknown) => {
    if (error instanceof ProviderRejectedError) {
      return undefined;
    }
    throw error;
  });
  if (fetched === undefined || fetched.status !== reported.status) {
    return undefined;
  }
  if (fetched.amountMinor !== reported.amountMinor || fetched.currency !== reported.currency) {
    throw providerMismatch();
  }
  return fetched;
}

/**
 * The same for a refund, and it must also be ours. A refund is found by the
 * provider's id or by the id of ours that rode along in the event's metadata, so
 * a forged row could name a real refund of someone else's with the same amount.
 * The provider's own copy has to carry our refund's id.
 */
async function confirmRefund(
  provider: PaymentProvider,
  reported: ProviderRefund,
  ourRefundId: string,
): Promise<ProviderRefund | undefined> {
  const fetched = await provider.getRefund(reported.id).catch((error: unknown) => {
    if (error instanceof ProviderRejectedError) {
      return undefined;
    }
    throw error;
  });
  if (
    fetched === undefined ||
    fetched.status !== reported.status ||
    fetched.ourRefundId !== ourRefundId
  ) {
    return undefined;
  }
  if (fetched.amountMinor !== reported.amountMinor || fetched.currency !== reported.currency) {
    throw providerMismatch();
  }
  return fetched;
}

/**
 * The provider's own copy of a dispute an event names, with the payment it is about. As for a
 * capture, the row is the receiver's and could be forged: the event only says *which* dispute, and
 * what it is, how much and where it stands is what the provider answers now, never what the event
 * carried. `undefined`: the provider does not know the dispute.
 */
async function confirmDispute(
  provider: PaymentProvider,
  disputeId: string,
): Promise<ProviderDispute | undefined> {
  return provider.getDispute(disputeId).catch((error: unknown) => {
    if (error instanceof ProviderRejectedError) {
      return undefined;
    }
    throw error;
  });
}

async function handleDispute(
  client: pg.PoolClient,
  provider: PaymentProvider,
  event: InboxRow,
): Promise<Handled> {
  const named = readDispute(event.payload.object);
  if (named === undefined) {
    // Not ignored, unlike an object of a kind we do not act on: a dispute event we cannot read
    // (a status the provider added, another currency) means money may have moved at the provider
    // that nothing here books, so it ends as a failed event that someone can see.
    throw new Error("a dispute event in a shape this system does not read");
  }
  const confirmed = await confirmDispute(provider, named.id);
  if (confirmed === undefined) {
    return { status: "ignored", outcome: NOT_CONFIRMED };
  }
  const found =
    confirmed.providerPaymentId === undefined
      ? undefined
      : await client.query<{ id: string; merchant_id: string }>(
          "SELECT id, merchant_id FROM payments WHERE provider_payment_id = $1",
          [confirmed.providerPaymentId],
        );
  const payment = found?.rows[0];
  if (payment === undefined) {
    return { status: "ignored", outcome: "no_matching_payment" };
  }

  const ids = { merchantId: payment.merchant_id, paymentId: payment.id };
  return locating(ids, async () => {
    // From here on every write is confined to this payment's merchant.
    await setMerchantScope(client, ids.merchantId);
    const synced = await applyDisputeStatus(
      client,
      { id: ids.paymentId, merchantId: ids.merchantId },
      confirmed,
    );
    return { status: "processed", outcome: synced.changed ? "applied" : "no_change", ...ids };
  });
}

function asUuid(value: unknown): string | undefined {
  const parsed = uuid.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * A notification about a Checkout Session. The session it carries is a
 * snapshot from the moment the event was made, and notifications arrive in
 * any order. That is safe because a payment only moves forward: a snapshot
 * that is older than what we already know is not a step forward and changes
 * nothing.
 */
async function handleSession(
  client: pg.PoolClient,
  provider: PaymentProvider,
  event: InboxRow,
): Promise<Handled> {
  const session = readSession(event.payload.object);
  if (session === undefined) {
    return { status: "ignored", outcome: "unreadable_object" };
  }
  const found = await client.query<{ id: string; merchant_id: string }>(
    "SELECT id, merchant_id FROM payments WHERE provider_payment_id = $1",
    [session.id],
  );
  const payment = found.rows[0];
  if (payment === undefined) {
    // The session may be ours and not linked yet: the provider can notify
    // before the API has stored the session id it was just given.
    const ownId = asUuid(session.metadata?.payment_id);
    const own =
      ownId === undefined
        ? undefined
        : await client.query("SELECT 1 FROM payments WHERE id = $1 AND status = 'created'", [
            ownId,
          ]);
    if (own !== undefined && own.rowCount === 1) {
      throw new NotYet("the payment is not linked to its session yet");
    }
    return { status: "ignored", outcome: "no_matching_payment" };
  }

  const ids = { merchantId: payment.merchant_id, paymentId: payment.id };
  return locating(ids, () =>
    settleSession(client, provider, event, sessionToPayment(session), ids),
  );
}

async function settleSession(
  client: pg.PoolClient,
  provider: PaymentProvider,
  event: InboxRow,
  fromEvent: ProviderPayment,
  ids: Located,
): Promise<Handled> {
  let reported = fromEvent;

  // An async failure's session must read as a settle-later payment (complete
  // and unpaid). Anything else is a malformed event; reject it before asking the
  // provider or writing anything.
  if (event.event_type === ASYNC_FAILED && reported.status !== "pending") {
    return { status: "ignored", outcome: "inconsistent_event", ...ids };
  }
  if (CONFIRMED_SESSION_STATUSES.includes(reported.status) || event.event_type === ASYNC_FAILED) {
    // A capture books money, and an expiry or an async failure closes a payment
    // for good: take the provider's word for it, not the row's. For a failure the
    // provider's session still reads as waiting (it never says "failed"), so what
    // this catches is a failure claimed for a payment the provider has meanwhile
    // been paid for (H8). Asked before any write, so a failure here leaves
    // nothing to undo.
    const confirmed = await confirmSession(provider, reported);
    if (confirmed === undefined) {
      return { status: "ignored", outcome: NOT_CONFIRMED, ...ids };
    }
    reported = confirmed;
  }

  // From here on every write is confined to this payment's merchant.
  await setMerchantScope(client, ids.merchantId);

  let changed = (await applyProviderStatus(client, ids.paymentId, reported, "webhook")).changed;
  if (event.event_type === ASYNC_FAILED) {
    // The one thing only a notification can say: a payment that was waiting
    // for its money will not get it. If this event overtook the one that
    // said "pending", the line above has just applied that first.
    const failed = await applyProviderStatus(
      client,
      ids.paymentId,
      { ...reported, status: "failed" },
      "webhook",
    );
    changed = changed || failed.changed;
  }
  return { status: "processed", outcome: changed ? "applied" : "no_change", ...ids };
}

async function handleRefund(
  client: pg.PoolClient,
  provider: PaymentProvider,
  event: InboxRow,
): Promise<Handled> {
  const stripeRefund = readRefund(event.payload.object);
  if (stripeRefund === undefined) {
    return { status: "ignored", outcome: "unreadable_object" };
  }
  const eventRefund = refundToProviderRefund(stripeRefund);
  // By the provider's id, or by our own id that was sent along when the
  // refund was asked for: the provider can notify before the API has stored
  // the id it was just given.
  const ownId = asUuid(stripeRefund.metadata?.refund_id) ?? null;
  const found = await client.query<{
    id: string;
    merchant_id: string;
    payment_id: string;
    provider_refund_id: string | null;
  }>(
    `SELECT id, merchant_id, payment_id, provider_refund_id FROM refunds
     WHERE provider_refund_id = $1 OR (id = $2::uuid AND provider_refund_id IS NULL)
     ORDER BY provider_refund_id IS NULL
     LIMIT 1`,
    [eventRefund.id, ownId],
  );
  const refund = found.rows[0];
  if (refund === undefined) {
    return { status: "ignored", outcome: "no_matching_refund" };
  }

  const ids = { merchantId: refund.merchant_id, paymentId: refund.payment_id };
  return locating(ids, () =>
    settleRefund(
      client,
      provider,
      { id: refund.id, providerRefundId: refund.provider_refund_id },
      eventRefund,
      ids,
    ),
  );
}

async function settleRefund(
  client: pg.PoolClient,
  provider: PaymentProvider,
  refund: { readonly id: string; readonly providerRefundId: string | null },
  eventRefund: ProviderRefund,
  ids: Located,
): Promise<Handled> {
  let reported = eventRefund;
  // A refund that succeeds books its ledger entries and one that fails frees its
  // amount to be refunded again, and neither can be taken back. An event that
  // would also be the first to say what the provider's id of our refund is has
  // to be right about that, or the real id would never match again.
  const consequential = reported.status !== "pending" || refund.providerRefundId === null;
  if (consequential) {
    const confirmed = await confirmRefund(provider, reported, refund.id);
    if (confirmed === undefined) {
      return { status: "ignored", outcome: NOT_CONFIRMED, ...ids };
    }
    reported = confirmed;
  }

  await setMerchantScope(client, ids.merchantId);
  const synced = await applyRefundStatus(client, refund.id, reported);
  return { status: "processed", outcome: synced.changed ? "applied" : "no_change", ...ids };
}

async function handle(
  client: pg.PoolClient,
  provider: PaymentProvider,
  event: InboxRow,
): Promise<Handled> {
  if (SESSION_EVENTS.includes(event.event_type)) {
    return handleSession(client, provider, event);
  }
  if (REFUND_EVENTS.includes(event.event_type)) {
    return handleRefund(client, provider, event);
  }
  if (DISPUTE_EVENTS.includes(event.event_type)) {
    return handleDispute(client, provider, event);
  }
  return { status: "ignored", outcome: "unhandled_type" };
}

type Step = "empty" | keyof InboxSummary;

/**
 * Takes one due event and handles it, all in one transaction: the event's
 * row stays locked while the payment changes, and both are committed
 * together. An event is therefore never marked done without its effect, and
 * never applied without being marked done.
 *
 * SKIP LOCKED lets several workers run at once without waiting on each other
 * or taking the same event.
 */
async function processNext(
  pool: pg.Pool,
  provider: PaymentProvider,
  options: InboxOptions,
  dueBy: string,
): Promise<Step> {
  return withTransaction(pool, async (client) => {
    const due = await client.query<InboxRow>(
      `SELECT id, event_type, payload, attempts FROM webhook_inbox
       WHERE status = 'received' AND next_attempt_at <= $1::timestamptz
       ORDER BY next_attempt_at, id
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
      [dueBy],
    );
    const event = due.rows[0];
    if (event === undefined) {
      return "empty";
    }

    // A savepoint: if handling fails, what it wrote is undone, and the
    // failure itself is still recorded on the event's row.
    await client.query("SAVEPOINT handling");
    // What is known of the event's payment once handling has returned: a failure after that point
    // (the deferred checks below) is as attributable as one inside the handler.
    let known: Located | undefined;
    try {
      const handled = await handle(client, provider, event);
      if (handled.merchantId !== undefined && handled.paymentId !== undefined) {
        known = { merchantId: handled.merchantId, paymentId: handled.paymentId };
      }
      // The ledger and state-machine checks are DEFERRABLE and would otherwise
      // fire at COMMIT, outside this try, where a violation would roll the whole
      // run back and never count the attempt, leaving the event first in line
      // forever. Firing them now turns any such failure into a normal attempt.
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await client.query(
        `UPDATE webhook_inbox
         SET status = $2, outcome = $3, merchant_id = $4, payment_id = $5,
             attempts = attempts + 1, last_error = NULL, processed_at = now()
         WHERE id = $1`,
        [
          event.id,
          handled.status,
          handled.outcome,
          handled.merchantId ?? null,
          handled.paymentId ?? null,
        ],
      );
      return handled.status;
    } catch (error) {
      await client.query("ROLLBACK TO SAVEPOINT handling");
      const attempts = event.attempts + 1;
      const isLastAttempt = attempts >= options.maxAttempts;
      const message = error instanceof Error ? error.message : "unknown error";
      const located = error instanceof FailedAt ? error.located : known;
      // The merchant and payment are kept once known, so a row that is set aside for good can be seen
      // by the merchant it belongs to. A later failure that does not know them leaves them as they are.
      await client.query(
        `UPDATE webhook_inbox
         SET status = $2, attempts = $3, last_error = $4,
             next_attempt_at = now() + make_interval(secs => $5),
             merchant_id = coalesce($6::uuid, merchant_id),
             payment_id = coalesce($7::uuid, payment_id),
             processed_at = CASE WHEN $2 = 'failed' THEN now() END
         WHERE id = $1`,
        [
          event.id,
          isLastAttempt ? "failed" : "received",
          attempts,
          message.slice(0, MAX_ERROR_LENGTH),
          backoffSeconds(options.retryBaseSeconds, attempts),
          located?.merchantId ?? null,
          located?.paymentId ?? null,
        ],
      );
      return isLastAttempt ? "failed" : "retried";
    }
  });
}

/**
 * Handles the events that are due, oldest first, up to the limit. "Due" is
 * decided once, by the database's clock when the run starts: an event that
 * fails during the run is due again later, never in the same run, so one run
 * cannot spend all of an event's attempts.
 */
export async function processInbox(
  pool: pg.Pool,
  provider: PaymentProvider,
  options: InboxOptions,
): Promise<InboxSummary> {
  const summary: InboxSummary = { processed: 0, ignored: 0, retried: 0, failed: 0 };
  const clock = await pool.query<{ now: string }>("SELECT now()::text AS now");
  const dueBy = clock.rows[0]?.now;
  if (dueBy === undefined) {
    throw new Error("the database did not tell the time");
  }
  for (let handled = 0; handled < options.limit; handled += 1) {
    const step = await processNext(pool, provider, options, dueBy);
    if (step === "empty") {
      break;
    }
    summary[step] += 1;
  }
  return summary;
}
