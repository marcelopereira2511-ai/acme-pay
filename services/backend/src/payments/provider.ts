import type { Currency } from "./money.ts";
import type { ProviderStatus } from "./state.ts";

/** A payment as the provider sees it, reduced to what this system acts on. */
export interface ProviderPayment {
  readonly id: string;
  readonly status: ProviderStatus;
  readonly amountMinor: number;
  readonly currency: Currency;
  /** Where the customer pays. Absent once the payment can no longer be paid. */
  readonly checkoutUrl: string | undefined;
}

/**
 * Where a refund stands at the provider.
 * - pending: accepted, the money has not gone back yet.
 * - succeeded: the money is on its way to the customer.
 * - failed: it will not happen.
 */
export const PROVIDER_REFUND_STATUSES = ["pending", "succeeded", "failed"] as const;

export type ProviderRefundStatus = (typeof PROVIDER_REFUND_STATUSES)[number];

/** A refund as the provider sees it, reduced to what this system acts on. */
export interface ProviderRefund {
  readonly id: string;
  readonly status: ProviderRefundStatus;
  readonly amountMinor: number;
  readonly currency: Currency;
  /** Our own refund id, as we sent it along when the refund was asked for. */
  readonly ourRefundId?: string | undefined;
}

/**
 * Where a dispute stands at the provider. `warning_*` is an inquiry that no money has followed;
 * the others are disputes proper, and the funds are withdrawn from the first of them on.
 * `charge_refunded` ends a dispute in the merchant's favour, as `won` does.
 */
export const PROVIDER_DISPUTE_STATUSES = [
  "warning_needs_response",
  "warning_under_review",
  "warning_closed",
  "needs_response",
  "under_review",
  "won",
  "lost",
  "charge_refunded",
] as const;

export type ProviderDisputeStatus = (typeof PROVIDER_DISPUTE_STATUSES)[number];

/** A dispute as the provider sees it, reduced to what this system acts on. */
export interface ProviderDispute {
  readonly id: string;
  readonly status: ProviderDisputeStatus;
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly reason: string;
  /** The provider's id of the payment disputed (its checkout session); unknown to us if absent. */
  readonly providerPaymentId: string | undefined;
  readonly evidenceDueBy: Date | undefined;
}

export interface CreateProviderRefund {
  /** Sent as the provider's idempotency key: retrying never refunds twice. */
  readonly idempotencyKey: string;
  /** The provider's id of the payment being refunded. */
  readonly providerPaymentId: string;
  readonly amountMinor: number;
  readonly reason: RefundReason | undefined;
  /** Our ids, stored with the provider so the records can be matched. */
  readonly refundId: string;
  readonly paymentId: string;
}

export const REFUND_REASONS = ["duplicate", "fraudulent", "requested_by_customer"] as const;

export type RefundReason = (typeof REFUND_REASONS)[number];

export interface CreateProviderPayment {
  /** Sent as the provider's idempotency key: retrying never creates a second payment. */
  readonly idempotencyKey: string;
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly description: string;
  /** Where the customer lands after the provider's payment page. */
  readonly redirectUrl: string;
  /** Our payment id, stored with the provider so the two records can be matched. */
  readonly paymentId: string;
}

/**
 * The only door to the payment provider. The implementation talks to Stripe;
 * tests and local development point the same implementation at the simulator.
 * Nothing outside this interface knows which provider is behind it.
 */
export interface PaymentProvider {
  createPayment(input: CreateProviderPayment): Promise<ProviderPayment>;
  getPayment(providerPaymentId: string): Promise<ProviderPayment>;
  createRefund(input: CreateProviderRefund): Promise<ProviderRefund>;
  getRefund(providerRefundId: string): Promise<ProviderRefund>;
  /**
   * Looks for the refund we asked for among the refunds the provider holds for
   * a payment, by the refund id we sent along. `undefined` means the provider
   * never received it.
   */
  findRefund(providerPaymentId: string, refundId: string): Promise<ProviderRefund | undefined>;
  /** A dispute as the provider holds it now, with the payment it is about. */
  getDispute(providerDisputeId: string): Promise<ProviderDispute>;
}

/** The provider could not be reached or failed on its side. Trying again later may work. */
export class ProviderUnavailableError extends Error {
  override readonly name = "ProviderUnavailableError";
  /**
   * True when the provider answered with a failure it will replay for the
   * same idempotency key. The next attempt must then use a new key.
   */
  readonly needsNewIdempotencyKey: boolean;

  constructor(message: string, needsNewIdempotencyKey: boolean) {
    super(message);
    this.needsNewIdempotencyKey = needsNewIdempotencyKey;
  }
}

/** The provider understood the request and refused it. Trying again will not help. */
export class ProviderRejectedError extends Error {
  override readonly name = "ProviderRejectedError";
}
