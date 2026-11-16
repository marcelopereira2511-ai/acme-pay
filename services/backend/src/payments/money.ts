// Money is always an integer number of minor units (cents), here and at the
// provider. No decimal or floating-point amount exists anywhere in the system.

export const CURRENCIES = ["EUR"] as const;

export type Currency = (typeof CURRENCIES)[number];

/** The provider's minimum charge in euros: 0.50. */
export const MIN_AMOUNT_MINOR = 50;

/** Upper bound of a single payment, in minor units: 1,000,000.00. */
export const MAX_AMOUNT_MINOR = 100_000_000;
