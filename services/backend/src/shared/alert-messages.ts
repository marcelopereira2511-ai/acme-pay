/**
 * Log messages that a log-based alert in the cloud matches (threat model F8).
 * The Terraform's monitoring module filters on these exact strings, and
 * `test/alert-messages.test.ts` fails if the two drift apart: change both.
 */
export const ALERT_MESSAGES = {
  /** A request refused by a rate limit. Alerted on volume, not on each one. */
  rateLimited: "rate limited",
  /** A person erased their account. */
  accountErased: "account erased",
  /** A member's role was changed. */
  roleChanged: "member role changed",
  /** A member was removed from a merchant: the one team change that cannot be undone. */
  memberRemoved: "member removed",
  /** Money the provider received for a payment that failed here (H8). */
  failedButPaid: "payment failed here but the provider says it was paid",
  /** A query a model wrote was refused by the allow-list (ADR 0025). */
  queryRefused: "generated query refused",
  /** A request failed for a reason nobody planned for. */
  unhandledError: "unhandled error",
} as const;
