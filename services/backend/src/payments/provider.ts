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

export interface CreateProviderPayment {
  /** Sent as the provider's idempotency key: retrying never creates a second payment. */
  readonly idempotencyKey: string;
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly description: string;
  readonly redirectUrl: string;
  readonly webhookUrl: string | undefined;
  /** Our payment id, stored with the provider so the two records can be matched. */
  readonly paymentId: string;
}

/**
 * The only door to the payment provider. The real implementation talks to
 * Mollie; tests and local development point the same implementation at the
 * simulator.
 */
export interface PaymentProvider {
  createPayment(input: CreateProviderPayment): Promise<ProviderPayment>;
  getPayment(providerPaymentId: string): Promise<ProviderPayment>;
}

/** The provider could not be reached or failed on its side. Trying again later may work. */
export class ProviderUnavailableError extends Error {
  override readonly name = "ProviderUnavailableError";
  /** Whether repeating the same call straight away has a chance of working. */
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.retryable = retryable;
  }
}

/** The provider understood the request and refused it. Trying again will not help. */
export class ProviderRejectedError extends Error {
  override readonly name = "ProviderRejectedError";
}
