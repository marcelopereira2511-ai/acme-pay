/**
 * What to do with the form and its Idempotency-Key after a refund request that
 * did not succeed.
 *
 * - `edit`: nothing was created, so the key is unused. The person may change
 *   anything and try again with the same key.
 * - `fresh`: a refund was recorded under the key and is over (refused). The key
 *   is spent, so the next attempt needs a new one; the person may change anything.
 * - `same`: a refund may already exist at the provider. Only the identical
 *   request may be sent again, with the same key, and then it cannot refund twice.
 */
export type RetryAdvice = "edit" | "fresh" | "same";

export type RefundFailure =
  /** The second factor is missing or too old: go and enter a code, then come back. */
  | { readonly kind: "step_up" }
  /** Something to tell the person, in words written here and never taken from the API. */
  | {
      readonly kind: "message";
      readonly message: string;
      readonly next: RetryAdvice;
      /** The field the message is about, so it can be marked. */
      readonly field?: "amount";
    };

interface Known {
  readonly message: string;
  readonly next: RetryAdvice;
  readonly field?: "amount";
}

const KNOWN: Readonly<Record<string, Known>> = {
  forbidden: { message: "Your role cannot issue refunds. Ask an owner or an admin.", next: "edit" },
  payment_not_refundable: { message: "Only a paid payment can be refunded.", next: "edit" },
  refund_exceeds_payment: {
    message: "That is more than what is left of the payment to refund.",
    next: "edit",
    field: "amount",
  },
  provider_rejected: { message: "The payment provider refused this refund.", next: "fresh" },
  idempotency_key_reused: {
    message: "This form was already used for a different refund. Check the amount and try again.",
    next: "fresh",
  },
  provider_unavailable: {
    message:
      "The payment provider is not answering. Try again: the same request will not refund twice.",
    next: "same",
  },
  rate_limited: { message: "Too many attempts. Wait a minute and try again.", next: "edit" },
  validation_error: { message: "Check the amount and try again.", next: "edit", field: "amount" },
  not_found: { message: "This payment was not found.", next: "edit" },
  preview_unavailable: { message: "Refunds are not available in the preview build.", next: "edit" },
};

// Anything else, including an answer that never came: the refund may or may not
// exist, so the only safe move is to send the identical request again.
const UNKNOWN: Known = {
  message:
    "The refund could not be confirmed. Press Refund to send the same request again, which cannot refund twice, or close this window and check the refunds list.",
  next: "same",
};

/**
 * What to do about a refused or failed refund request. Only the status and the
 * error's code are read: the API's own message is never shown, so nothing it
 * says (and nothing a proxy in between invents) can reach the page.
 */
export function refundFailure(status: number, code: string): RefundFailure {
  if (status === 403 && code === "step_up_required") {
    return { kind: "step_up" };
  }
  // hasOwn: a code such as "constructor" must not find something on the prototype.
  const known = Object.hasOwn(KNOWN, code) ? KNOWN[code] : undefined;
  return { kind: "message", ...(known ?? UNKNOWN) };
}
