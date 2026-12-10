import { z } from "zod";
import type { Currency } from "./money.ts";
import {
  PROVIDER_DISPUTE_STATUSES,
  type ProviderDispute,
  type ProviderPayment,
  type ProviderRefund,
  type ProviderRefundStatus,
} from "./provider.ts";
import type { ProviderStatus } from "./state.ts";

// What Stripe sends, reduced to the fields this system acts on, and the only
// place that knows Stripe's field names. Used for API responses and for
// webhook events alike. Unknown fields are ignored on purpose: the provider
// may add some at any time.

// Checkout Session ids of test mode. Checked before an id is ever sent back to
// the provider, and a second barrier against live mode.
export const TEST_SESSION_ID = /^cs_test_[A-Za-z0-9]+$/;
export const REFUND_ID = /^re_[A-Za-z0-9_]+$/;
/** Stripe gives a dispute a `du_` id (seen at the real sandbox, 2026-12-10); `dp_` is the older one. */
export const DISPUTE_ID = /^d[pu]_[A-Za-z0-9_]{1,250}$/;
const PAYMENT_INTENT_ID = /^pi_[A-Za-z0-9_]+$/;
const MAX_METADATA_LENGTH = 100;

const metadataId = z.string().max(MAX_METADATA_LENGTH).nullish();

const sessionSchema = z.object({
  id: z.string().regex(TEST_SESSION_ID),
  // A session from live mode is refused whatever else it says.
  livemode: z.literal(false),
  status: z.enum(["open", "complete", "expired"]),
  payment_status: z.enum(["paid", "unpaid", "no_payment_required"]),
  amount_total: z.number().int().positive(),
  currency: z.literal("eur"),
  url: z.url().nullish(),
  payment_intent: z.string().regex(PAYMENT_INTENT_ID).nullish(),
  metadata: z.object({ payment_id: metadataId }).nullish(),
});

export type StripeSession = z.infer<typeof sessionSchema>;

const refundSchema = z.object({
  id: z.string().regex(REFUND_ID),
  object: z.literal("refund"),
  status: z.enum(["pending", "requires_action", "succeeded", "failed", "canceled"]),
  amount: z.number().int().positive(),
  currency: z.literal("eur"),
  metadata: z.object({ refund_id: metadataId, payment_id: metadataId }).nullish(),
});

export type StripeRefund = z.infer<typeof refundSchema>;

const disputeSchema = z.object({
  id: z.string().regex(DISPUTE_ID),
  object: z.literal("dispute"),
  status: z.enum(PROVIDER_DISPUTE_STATUSES),
  amount: z.number().int().positive(),
  currency: z.literal("eur"),
  reason: z.string().regex(/^[a-z_]{1,50}$/),
  payment_intent: z.string().regex(PAYMENT_INTENT_ID).nullish(),
  evidence_details: z.object({ due_by: z.number().int().positive().nullish() }).nullish(),
});

export type StripeDispute = z.infer<typeof disputeSchema>;

/** `undefined` when the value is not a test-mode session in the expected shape. */
export function readSession(body: unknown): StripeSession | undefined {
  const parsed = sessionSchema.safeParse(body);
  return parsed.success ? parsed.data : undefined;
}

export function readDispute(body: unknown): StripeDispute | undefined {
  const parsed = disputeSchema.safeParse(body);
  return parsed.success ? parsed.data : undefined;
}

export function readRefund(body: unknown): StripeRefund | undefined {
  const parsed = refundSchema.safeParse(body);
  return parsed.success ? parsed.data : undefined;
}

/**
 * A Checkout Session has two fields that together say where the payment is.
 * `complete` with `unpaid` is a payment method that settles later (a bank
 * debit, for example): the customer is done and the money is not there yet.
 *
 * When such a payment later fails, the session stays `complete` and `unpaid`,
 * so asking the provider can never tell. Only the async_payment_failed
 * notification does; the inbox turns it into `failed`.
 */
export function sessionStatus(session: StripeSession): ProviderStatus {
  if (session.status === "expired") {
    return "expired";
  }
  if (session.status === "open") {
    return "open";
  }
  return session.payment_status === "unpaid" ? "pending" : "paid";
}

const EUR: Currency = "EUR";

export function sessionToPayment(session: StripeSession): ProviderPayment {
  return {
    id: session.id,
    status: sessionStatus(session),
    amountMinor: session.amount_total,
    currency: EUR,
    checkoutUrl: session.url ?? undefined,
  };
}

function refundStatus(status: StripeRefund["status"]): ProviderRefundStatus {
  switch (status) {
    case "succeeded":
      return "succeeded";
    case "failed":
    case "canceled":
      return "failed";
    // requires_action: the customer still has to do something; not settled.
    case "pending":
    case "requires_action":
      return "pending";
  }
}

export function refundToProviderRefund(refund: StripeRefund): ProviderRefund {
  return {
    id: refund.id,
    status: refundStatus(refund.status),
    amountMinor: refund.amount,
    currency: EUR,
    ourRefundId: refund.metadata?.refund_id ?? undefined,
  };
}

const MS_PER_SECOND = 1000;

/** The dispute, with the payment it is about when the caller has found it. */
export function disputeToProviderDispute(
  dispute: StripeDispute,
  providerPaymentId: string | undefined,
): ProviderDispute {
  const dueBy = dispute.evidence_details?.due_by;
  return {
    id: dispute.id,
    status: dispute.status,
    amountMinor: dispute.amount,
    currency: EUR,
    reason: dispute.reason,
    providerPaymentId,
    evidenceDueBy:
      dueBy === null || dueBy === undefined ? undefined : new Date(dueBy * MS_PER_SECOND),
  };
}
