import { currencyExponent } from "./format";

// The most a single amount may be, in minor units. Mirrors MAX_AMOUNT_MINOR in
// the backend (src/payments/money.ts), which is the one that enforces it.
const MAX_AMOUNT_MINOR = 100_000_000;

// Digits, then optionally one "." or "," and more digits. No sign, no thousands
// separator, no exponent, no currency symbol: what is typed must mean one thing.
const AMOUNT = /^(\d+)(?:([.,])(\d+))?$/;

// For a currency with three decimals, "1,234" is either 1.234 or one thousand
// two hundred and thirty-four, and guessing wrong is a thousandfold error.
const AMBIGUOUS_FRACTION_DIGITS = 3;

/**
 * "10.50" → 1050. Reads an amount a person typed into a whole number of minor
 * units, without ever going through floating point, or returns undefined when
 * it is not an amount that can be refunded (zero, negative, too many decimals
 * for the currency, over the limit, ambiguous, or not a plain number).
 */
export function parseMoneyInput(text: string, currency: string): number | undefined {
  const match = AMOUNT.exec(text.trim());
  if (match === null) {
    return undefined;
  }
  const exponent = currencyExponent(currency);
  const whole = match[1] ?? "";
  const separator = match[2];
  const fraction = match[3] ?? "";
  if (fraction.length > exponent) {
    return undefined;
  }
  if (separator === "," && fraction.length === AMBIGUOUS_FRACTION_DIGITS) {
    return undefined;
  }
  const minor = Number(whole + fraction.padEnd(exponent, "0"));
  if (!Number.isSafeInteger(minor) || minor <= 0 || minor > MAX_AMOUNT_MINOR) {
    return undefined;
  }
  return minor;
}

/**
 * 1050, "EUR" → "10.50": an amount as it is typed into the field, whole units
 * first. The inverse of parseMoneyInput.
 */
export function amountInputValue(amountMinor: number, currency: string): string {
  const exponent = currencyExponent(currency);
  if (exponent === 0) {
    return String(amountMinor);
  }
  const scale = 10 ** exponent;
  const whole = Math.trunc(amountMinor / scale);
  const fraction = String(amountMinor % scale).padStart(exponent, "0");
  return `${whole}.${fraction}`;
}
