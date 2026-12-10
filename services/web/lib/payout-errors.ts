import type { RetryAdvice } from "./refund-errors";

/**
 * What to tell the person, and what the form must do with its Idempotency-Key, after a request
 * for a payout that did not succeed. The advice means what it does for a refund and a payment:
 * `edit` (nothing was made: change the amount, keep the key), `fresh` (the key is spent: take a
 * new one) and `same` (a payout may exist: only the identical request may be sent again, which
 * cannot pay out twice).
 */
export interface PayoutFailure {
  readonly message: string;
  readonly next: RetryAdvice;
  /** The message is about the amount, so the field can be marked. */
  readonly field?: "amount";
}

const KNOWN: Readonly<Record<string, PayoutFailure>> = {
  forbidden: {
    message: "Your role cannot make payouts. Ask an owner or an admin.",
    next: "edit",
  },
  merchant_suspended: { message: "This merchant is suspended.", next: "edit" },
  insufficient_balance: {
    message: "That is more than the balance available. Check the balance and try again.",
    next: "edit",
    field: "amount",
  },
  validation_error: {
    message: "Enter an amount such as 10.50, more than zero.",
    next: "edit",
    field: "amount",
  },
  rate_limited: { message: "Too many attempts. Wait a minute and try again.", next: "edit" },
  idempotency_key_reused: {
    message: "This form was already used for a different payout. Check the amount and try again.",
    next: "fresh",
  },
  idempotency_key_required: {
    message: "The form could not be sent as it was. Close this window and try again.",
    next: "fresh",
  },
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
  preview_unavailable: {
    message: "Payouts are not available in the preview build.",
    next: "edit",
  },
};

// Anything else, including an answer that never came: the payout may or may not exist, so the
// only safe move is to send the identical request again.
const UNKNOWN: PayoutFailure = {
  message:
    "The payout could not be confirmed. Press Pay out to send the same request again, which cannot pay out twice, or close this window and check the payouts list.",
  next: "same",
};

/**
 * What to do about a refused or failed request. Only the error's code is read: the API's own
 * message is never shown, so nothing it says (and nothing a proxy in between invents) can reach
 * the page.
 */
export function payoutFailure(code: string): PayoutFailure {
  // hasOwn: a code such as "constructor" must not find something on the prototype.
  return Object.hasOwn(KNOWN, code) ? (KNOWN[code] ?? UNKNOWN) : UNKNOWN;
}
