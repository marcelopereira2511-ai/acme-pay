// Display formatting. Money stays an integer count of minor units everywhere
// except at the very edge of rendering, where it is shown with its decimal.

const currencyFormatters = new Map<string, Intl.NumberFormat>();

function formatterFor(currency: string): Intl.NumberFormat {
  let formatter = currencyFormatters.get(currency);
  if (formatter === undefined) {
    // No forced fraction digits: each currency's own exponent is used, so a
    // zero-decimal currency (JPY) and a three-decimal one (KWD) both render
    // correctly — and the same exponent converts the minor units below.
    formatter = new Intl.NumberFormat("en-IE", { style: "currency", currency });
    currencyFormatters.set(currency, formatter);
  }
  return formatter;
}

/** How many decimal places a currency has: 2 for EUR, 0 for JPY, 3 for KWD. */
export function currencyExponent(currency: string): number {
  return formatterFor(currency).resolvedOptions().maximumFractionDigits ?? 2;
}

/**
 * 4200, "EUR" → "€42.00". Display only; never used for arithmetic. The divisor
 * follows the currency's exponent (100 for EUR, 1 for JPY, 1000 for KWD), not a
 * fixed 100.
 */
export function formatMoney(amountMinor: number, currency: string): string {
  return formatterFor(currency).format(amountMinor / 10 ** currencyExponent(currency));
}

const dateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  // Always UTC with the zone shown, so the reader never mistakes it for local
  // time (the server renders in its own zone otherwise).
  timeZone: "UTC",
  timeZoneName: "short",
});

/** ISO string → "22 Nov 2026, 14:30 UTC". */
export function formatDateTime(iso: string): string {
  return dateFormatter.format(new Date(iso));
}

/** Pass rate as a percentage, or null when there were no cases to run. */
export function passRate(passed: number, n: number): number | null {
  if (n <= 0) {
    return null;
  }
  return (Math.min(passed, n) / n) * 100;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A compact, stable "time ago" for tables. Computed once at render. */
export function formatRelative(iso: string, now: number = Date.now()): string {
  const diff = now - new Date(iso).getTime();
  if (diff < MINUTE) {
    return "just now";
  }
  if (diff < HOUR) {
    return `${Math.floor(diff / MINUTE)}m ago`;
  }
  if (diff < DAY) {
    return `${Math.floor(diff / HOUR)}h ago`;
  }
  return `${Math.floor(diff / DAY)}d ago`;
}

export type StatusTone = "positive" | "info" | "pending" | "danger" | "neutral";

const PAYMENT_TONES: Record<string, StatusTone> = {
  paid: "positive",
  open: "info",
  pending: "pending",
  failed: "danger",
  created: "neutral",
  // Grey, not red: an ordinary end, not a failure (plan correction).
  expired: "neutral",
};

const REFUND_TONES: Record<string, StatusTone> = {
  succeeded: "positive",
  pending: "pending",
  failed: "danger",
  created: "neutral",
};

const INBOX_TONES: Record<string, StatusTone> = {
  processed: "positive",
  received: "info",
  failed: "danger",
  // Grey: nothing to do, including a duplicate that was ignored.
  ignored: "neutral",
};

const DISPUTE_TONES: Record<string, StatusTone> = {
  won: "positive",
  charge_refunded: "positive",
  lost: "danger",
  // A dispute that waits for the merchant is the one that needs doing something.
  needs_response: "pending",
  warning_needs_response: "pending",
  under_review: "info",
  warning_under_review: "info",
  warning_closed: "neutral",
};

/** Green for a dispute the merchant won, red for one lost, amber for one waiting for an answer. */
export function disputeTone(status: string): StatusTone {
  // hasOwn: a word such as "constructor" must not find something on the prototype.
  return Object.hasOwn(DISPUTE_TONES, status) ? (DISPUTE_TONES[status] ?? "neutral") : "neutral";
}

export function paymentTone(status: string): StatusTone {
  return PAYMENT_TONES[status] ?? "neutral";
}

export function refundTone(status: string): StatusTone {
  return REFUND_TONES[status] ?? "neutral";
}

export function inboxTone(status: string): StatusTone {
  return INBOX_TONES[status] ?? "neutral";
}

const LABELS: Record<string, string> = {
  provider_receivable: "Provider receivable",
  merchant_balance: "Merchant balance",
  payment_captured: "Capture",
  payment_refunded: "Refund",
  requested_by_customer: "Requested by customer",
  duplicate: "Duplicate",
  fraudulent: "Fraudulent",
  charge_refunded: "Charge refunded",
  payout_paid: "Payout",
  dispute_withdrawn: "Dispute: funds taken",
  dispute_reinstated: "Dispute: funds returned",
};

/** Turns a snake_case domain term into a readable label, with known overrides. */
export function label(value: string): string {
  return LABELS[value] ?? value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, " ");
}
