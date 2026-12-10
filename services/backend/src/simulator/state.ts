import type { FastifyReply } from "fastify";
import type { ProviderDisputeStatus, ProviderRefundStatus } from "../payments/provider.ts";
import type { ProviderStatus } from "../payments/state.ts";
import type { WebhookEmitter } from "./webhooks.ts";

// Oldest entries are dropped beyond this; the simulator is not a datastore.
export const MAX_ENTRIES = 10_000;

export const TEST_KEY = /^Bearer (sk|rk)_test_/;

export interface SimulatedSession {
  readonly id: string;
  readonly amountTotal: number;
  readonly currency: string;
  readonly clientReferenceId: string | null;
  readonly created: number;
  /** The payment page's address, shown while the session can still be paid. */
  readonly url: string;
  /** Where the payment stands, in this system's words. */
  status: ProviderStatus;
  /** Exists once the customer has confirmed a payment, as at Stripe. */
  paymentIntent: string | null;
}

export interface SimulatedRefund {
  readonly id: string;
  readonly paymentIntent: string;
  readonly amount: number;
  readonly currency: string;
  readonly metadata: Readonly<Record<string, string>>;
  readonly created: number;
  status: ProviderRefundStatus;
}

export interface SimulatedDispute {
  readonly id: string;
  readonly paymentIntent: string;
  readonly amount: number;
  readonly currency: string;
  readonly reason: string;
  readonly created: number;
  /** Seconds since the epoch, as at Stripe. */
  readonly dueBy: number;
  status: ProviderDisputeStatus;
}

/** Everything the simulator remembers. In memory: a restart forgets it all. */
export interface SimulatorState {
  readonly sessions: Map<string, SimulatedSession>;
  readonly refunds: Map<string, SimulatedRefund>;
  readonly disputes: Map<string, SimulatedDispute>;
  readonly emitter: WebhookEmitter;
  /** The status the next refunds are created with. */
  nextRefundStatus: ProviderRefundStatus;
}

export function problem(
  reply: FastifyReply,
  status: number,
  type: string,
  message: string,
  extra: { code?: string; param?: string } = {},
): FastifyReply {
  return reply.code(status).send({ error: { type, message, ...extra } });
}

/** Adds an entry, dropping the oldest one when the map is full. */
export function remember<Value>(map: Map<string, Value>, key: string, value: Value): void {
  if (map.size >= MAX_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) {
      map.delete(oldest);
    }
  }
  map.set(key, value);
}

/** The two fields Stripe uses to say where a Checkout Session's payment stands. */
function sessionFields(status: ProviderStatus): { status: string; payment_status: string } {
  switch (status) {
    case "open":
      return { status: "open", payment_status: "unpaid" };
    case "pending":
      return { status: "complete", payment_status: "unpaid" };
    case "paid":
      return { status: "complete", payment_status: "paid" };
    case "expired":
      return { status: "expired", payment_status: "unpaid" };
  }
}

export function representSession(session: SimulatedSession): unknown {
  return {
    id: session.id,
    object: "checkout.session",
    livemode: false,
    mode: "payment",
    ...sessionFields(session.status),
    amount_total: session.amountTotal,
    currency: session.currency,
    client_reference_id: session.clientReferenceId,
    metadata: { payment_id: session.clientReferenceId },
    payment_intent: session.paymentIntent,
    created: session.created,
    url: session.status === "open" ? session.url : null,
  };
}

export function representRefund(refund: SimulatedRefund): unknown {
  return {
    id: refund.id,
    object: "refund",
    amount: refund.amount,
    currency: refund.currency,
    payment_intent: refund.paymentIntent,
    status: refund.status,
    metadata: refund.metadata,
    created: refund.created,
  };
}

/** A dispute as Stripe puts it in an event, with the evidence a customer's details would sit in. */
export function representDispute(dispute: SimulatedDispute): unknown {
  return {
    id: dispute.id,
    object: "dispute",
    amount: dispute.amount,
    currency: dispute.currency,
    reason: dispute.reason,
    status: dispute.status,
    payment_intent: dispute.paymentIntent,
    evidence: { customer_name: "A Customer", customer_email_address: "customer@example.com" },
    evidence_details: { due_by: dispute.dueBy },
    created: dispute.created,
  };
}
