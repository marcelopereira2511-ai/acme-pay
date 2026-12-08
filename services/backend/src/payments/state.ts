/**
 * Statuses the payment provider can report for a payment.
 * - open: the customer has not paid yet.
 * - pending: the customer finished, the money has not arrived (a method that settles later).
 * - paid: the money is there.
 * - expired: the payment page was closed or timed out without a payment.
 */
export const PROVIDER_STATUSES = ["open", "pending", "paid", "expired"] as const;

export type ProviderStatus = (typeof PROVIDER_STATUSES)[number];

/**
 * Two statuses are ours alone.
 * - created: the payment exists here and the provider has not confirmed it yet.
 * - failed: the provider refused to create it, or a pending payment did not settle.
 */
export type PaymentStatus = "created" | "failed" | ProviderStatus;

/** Every status a payment can have, for what has to accept any of them (a list filter). */
export const PAYMENT_STATUSES = ["created", "failed", ...PROVIDER_STATUSES] as const;

/**
 * The same edges as the payment_status_transitions table. The database is the
 * one that enforces them; this copy lets the API decide, before writing,
 * whether a status reported by the provider is a step forward or stale news.
 * An integration test fails if the two ever differ.
 */
export const TRANSITIONS: Readonly<Record<PaymentStatus, readonly PaymentStatus[]>> = {
  created: ["open", "failed"],
  open: ["pending", "paid", "expired"],
  pending: ["paid", "failed"],
  paid: [],
  failed: [],
  expired: [],
};

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return TRANSITIONS[from].includes(to);
}
