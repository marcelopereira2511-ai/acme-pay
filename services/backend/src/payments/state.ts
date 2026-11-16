/** Statuses the payment provider reports. The names are Mollie's. */
export const PROVIDER_STATUSES = [
  "open",
  "pending",
  "authorized",
  "paid",
  "failed",
  "canceled",
  "expired",
] as const;

export type ProviderStatus = (typeof PROVIDER_STATUSES)[number];

/** 'created' is ours alone: the payment exists here and the provider has not confirmed it yet. */
export type PaymentStatus = "created" | ProviderStatus;

/**
 * The same edges as the payment_status_transitions table. The database is the
 * one that enforces them; this copy lets the API decide, before writing,
 * whether a status reported by the provider is a step forward or stale news.
 * An integration test fails if the two ever differ.
 */
export const TRANSITIONS: Readonly<Record<PaymentStatus, readonly PaymentStatus[]>> = {
  created: ["open", "failed"],
  open: ["pending", "authorized", "paid", "failed", "canceled", "expired"],
  pending: ["authorized", "paid", "failed", "canceled", "expired"],
  authorized: ["paid", "failed", "canceled", "expired"],
  paid: [],
  failed: [],
  canceled: [],
  expired: [],
};

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return TRANSITIONS[from].includes(to);
}
