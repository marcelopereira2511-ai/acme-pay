import type { Role } from "./api/types";
import { parseMoneyInput } from "./money-input";

/** The one currency of the system. */
export const PAYOUT_CURRENCY = "EUR";

/**
 * Whether the person is offered the balance and the payouts: the roles that hold `balance:read`
 * and `payouts:read` in the API. The API and the database decide again; this only keeps the page
 * from offering a screen they would be refused.
 */
export function canSeeBalance(role: Role): boolean {
  return role === "owner" || role === "admin" || role === "analyst";
}

/** Whether the person is offered to pay out: the roles that hold `payouts:create`. */
export function canPayOut(role: Role): boolean {
  return role === "owner" || role === "admin";
}

/** Whether the person is offered the disputes: the roles that hold `disputes:read`. */
export function canSeeDisputes(role: Role): boolean {
  return role === "owner" || role === "admin" || role === "analyst" || role === "support";
}

/** A payout amount a person typed, in whole minor units, or undefined if it will not do. */
export function parsePayoutAmount(text: string): number | undefined {
  return parseMoneyInput(text, PAYOUT_CURRENCY);
}
