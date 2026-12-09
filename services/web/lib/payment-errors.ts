import type { RetryAdvice } from "./refund-errors";

/**
 * What to tell the person, and what the form must do with its Idempotency-Key, after a request
 * to create a payment that did not succeed. The advice means the same as for a refund:
 * `edit` (nothing was created: change anything, keep the key), `fresh` (a payment was recorded
 * under the key and is over: take a new key) and `same` (a payment may exist: only the identical
 * request may be sent again, which cannot create it twice).
 */
export interface PaymentFailure {
  readonly message: string;
  readonly next: RetryAdvice;
}

const KNOWN: Readonly<Record<string, PaymentFailure>> = {
  forbidden: {
    message: "Your role cannot create payments. Ask an owner, an admin or a developer.",
    next: "edit",
  },
  merchant_suspended: { message: "This merchant is suspended.", next: "edit" },
  validation_error: {
    message: "Check the amount and the description, and try again.",
    next: "edit",
  },
  rate_limited: { message: "Too many attempts. Wait a minute and try again.", next: "edit" },
  idempotency_key_reused: {
    message:
      "This form was already used for a different payment. Check the amount and the description and try again.",
    next: "fresh",
  },
  provider_rejected: { message: "The payment provider refused this payment.", next: "fresh" },
  provider_unavailable: {
    message:
      "The payment provider is not answering. Press Create payment to send the same request again: it cannot create the payment twice.",
    next: "same",
  },
  idempotency_in_progress: {
    message:
      "This request is still being processed. Wait a moment and press Create payment to send it again.",
    next: "same",
  },
  // Raised before the key is claimed, so nothing was created.
  terms_not_accepted: {
    message: "Accept the current terms of service first, then try again.",
    next: "edit",
  },
  no_membership: { message: "This account does not belong to a merchant.", next: "edit" },
  merchant_required: {
    message: "The merchant could not be chosen. Reload the page and try again.",
    next: "edit",
  },
  not_found: {
    message: "This merchant was not found. Reload the page and try again.",
    next: "edit",
  },
  idempotency_key_required: {
    message: "The form could not be sent as it was. Close this window and try again.",
    next: "fresh",
  },
  preview_unavailable: {
    message: "Creating payments is not available in the preview build.",
    next: "edit",
  },
};

// Anything else, including an answer that never came: the payment may or may not exist, so the
// only safe move is to send the identical request again.
const UNKNOWN: PaymentFailure = {
  message:
    "The payment could not be confirmed. Press Create payment to send the same request again, which cannot create it twice, or close this window and check the payments list.",
  next: "same",
};

/**
 * What to do about a refused or failed request. Only the error's code is read (a status that
 * says no more than the code is not looked at): the API's own message is never shown, so nothing it says (and nothing a proxy in between
 * invents) can reach the page.
 */
export function paymentFailure(code: string): PaymentFailure {
  // hasOwn: a code such as "constructor" must not find something on the prototype.
  return Object.hasOwn(KNOWN, code) ? (KNOWN[code] ?? UNKNOWN) : UNKNOWN;
}
