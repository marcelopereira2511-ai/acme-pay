import Stripe from "stripe";
import { z } from "zod";
import { readDispute, readRefund, readSession } from "./stripe-shapes.ts";

const MS_PER_SECOND = 1000;
const MAX_TYPE_LENGTH = 100;
const MAX_ID_LENGTH = 100;

// Stripe's event envelope. Only what is needed to store and route the event.
const eventSchema = z.object({
  id: z.string().regex(/^evt_[A-Za-z0-9_]{1,250}$/),
  object: z.literal("event"),
  type: z.string().min(1).max(MAX_TYPE_LENGTH),
  created: z.number().int().positive(),
  livemode: z.boolean(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});

/** What is kept of an event: the fields this system acts on, nothing else. */
export interface StoredEventPayload {
  readonly object: Readonly<Record<string, unknown>>;
}

export interface VerifiedEvent {
  readonly id: string;
  readonly type: string;
  readonly createdAt: Date;
  readonly payload: StoredEventPayload;
}

export type WebhookVerification =
  | { readonly kind: "verified"; readonly event: VerifiedEvent }
  /** Missing, malformed, wrong or too old signature. */
  | { readonly kind: "invalid_signature" }
  /** Signed by the provider, but not an event this system can read. */
  | { readonly kind: "invalid_event" }
  /** Signed by the provider for live mode, which this system never serves. */
  | { readonly kind: "live_mode" };

function shortString(value: unknown): string | null {
  return typeof value === "string" && value.length <= MAX_ID_LENGTH ? value : null;
}

/**
 * Reduces the object an event carries to the fields this system acts on. A
 * Checkout Session as Stripe sends it holds the customer's name, email and
 * address; none of that is needed here, so none of it is stored.
 */
function minimise(object: Readonly<Record<string, unknown>>): StoredEventPayload {
  const session = readSession(object);
  if (session !== undefined) {
    return {
      object: {
        id: session.id,
        object: "checkout.session",
        livemode: false,
        status: session.status,
        payment_status: session.payment_status,
        amount_total: session.amount_total,
        currency: session.currency,
        payment_intent: session.payment_intent ?? null,
        metadata: { payment_id: session.metadata?.payment_id ?? null },
      },
    };
  }
  const refund = readRefund(object);
  if (refund !== undefined) {
    return {
      object: {
        id: refund.id,
        object: "refund",
        status: refund.status,
        amount: refund.amount,
        currency: refund.currency,
        metadata: {
          refund_id: refund.metadata?.refund_id ?? null,
          payment_id: refund.metadata?.payment_id ?? null,
        },
      },
    };
  }
  // A dispute's evidence can hold the customer's name, e-mail and address: none of it is kept.
  const dispute = readDispute(object);
  if (dispute !== undefined) {
    return {
      object: {
        id: dispute.id,
        object: "dispute",
        status: dispute.status,
        amount: dispute.amount,
        currency: dispute.currency,
        reason: dispute.reason,
        payment_intent: dispute.payment_intent ?? null,
      },
    };
  }
  // An object we do not act on: its id and kind are enough to list it.
  return { object: { id: shortString(object["id"]), object: shortString(object["object"]) } };
}

/**
 * Checks that a request body was signed by Stripe with our webhook secret,
 * recently, and reads the event out of it. The check is Stripe's own
 * (`Stripe.webhooks.constructEvent`): an HMAC-SHA256 over the timestamp and
 * the exact bytes received, compared in constant time, refused when the
 * timestamp is older than the tolerance so a captured request cannot be
 * replayed later.
 *
 * The body must be the bytes as they arrived. A body that was parsed and
 * serialised again no longer matches its signature.
 */
export function verifyWebhook(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string,
  toleranceSeconds: number,
  now: Date = new Date(),
): WebhookVerification {
  if (signatureHeader === undefined) {
    return { kind: "invalid_signature" };
  }
  let untrusted: unknown;
  try {
    untrusted = Stripe.webhooks.constructEvent(
      rawBody,
      signatureHeader,
      secret,
      toleranceSeconds,
      undefined,
      // The SDK takes this one in milliseconds, unlike the timestamps it signs.
      now.getTime(),
    );
  } catch (error) {
    if (error instanceof Stripe.errors.StripeSignatureVerificationError) {
      return { kind: "invalid_signature" };
    }
    // Signed, but not JSON.
    return { kind: "invalid_event" };
  }

  const parsed = eventSchema.safeParse(untrusted);
  if (!parsed.success) {
    return { kind: "invalid_event" };
  }
  if (parsed.data.livemode) {
    return { kind: "live_mode" };
  }
  return {
    kind: "verified",
    event: {
      id: parsed.data.id,
      type: parsed.data.type,
      createdAt: new Date(parsed.data.created * MS_PER_SECOND),
      payload: minimise(parsed.data.data.object),
    },
  };
}

/** The header Stripe would send for this body. Used by the simulator and by tests. */
export function signWebhook(body: string, secret: string, now: Date = new Date()): string {
  return Stripe.webhooks.generateTestHeaderString({
    payload: body,
    secret,
    timestamp: Math.floor(now.getTime() / MS_PER_SECOND),
  });
}
