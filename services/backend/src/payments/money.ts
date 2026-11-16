export const CURRENCIES = ["EUR"] as const;

export type Currency = (typeof CURRENCIES)[number];

/** Upper bound of a single payment, in minor units: 1,000,000.00. */
export const MAX_AMOUNT_MINOR = 100_000_000;

const MINOR_UNIT_DIGITS: Readonly<Record<Currency, number>> = { EUR: 2 };

/** The provider's wire format: a decimal string such as "10.50". */
export interface DecimalAmount {
  readonly currency: Currency;
  readonly value: string;
}

/**
 * Minor units to a decimal string, using integer arithmetic only. A float
 * would turn 0.1 + 0.2 into 0.30000000000000004 somewhere along the way.
 */
export function toDecimalAmount(amountMinor: number, currency: Currency): DecimalAmount {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new RangeError("amount must be a positive integer number of minor units");
  }
  const digits = MINOR_UNIT_DIGITS[currency];
  const text = String(amountMinor).padStart(digits + 1, "0");
  const whole = text.slice(0, -digits);
  const fraction = text.slice(-digits);
  return { currency, value: `${whole}.${fraction}` };
}

/** A decimal string back to minor units. Rejects anything that is not exactly in the currency's format. */
export function toMinorUnits(amount: DecimalAmount): number {
  const digits = MINOR_UNIT_DIGITS[amount.currency];
  const pattern = new RegExp(`^(\\d+)\\.(\\d{${digits}})$`);
  const match = pattern.exec(amount.value);
  if (match === null) {
    throw new RangeError("amount is not a decimal with the currency's number of digits");
  }
  const amountMinor = Number(`${match[1]}${match[2]}`);
  if (!Number.isSafeInteger(amountMinor)) {
    throw new RangeError("amount is too large");
  }
  return amountMinor;
}
