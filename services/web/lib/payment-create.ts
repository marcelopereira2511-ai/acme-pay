import type { Membership } from "./api/client";
import { hasControlCharacter } from "./control-characters";

// What the API takes for a payment. The API is what enforces it (backend src/payments/money.ts and
// the create route's schema); these keep the form from sending what would be refused.
/** Euros only: the system refuses any other currency. */
export const PAYMENT_CURRENCY = "EUR";
/** The least a payment may be, in minor units (0.50). */
export const MIN_AMOUNT_MINOR = 50;
export const MAX_DESCRIPTION_LENGTH = 255;

// Who may create a payment. The API decides (permission "payments:write"); this only keeps the
// button from being offered to people it would refuse.
const CREATE_ROLES: readonly Membership["role"][] = ["owner", "admin", "developer"];

export function canCreatePayment(role: Membership["role"]): boolean {
  return CREATE_ROLES.includes(role);
}

export type Description =
  | { readonly ok: true; readonly description: string }
  | { readonly ok: false };

/** The description a person typed, trimmed, or a refusal. The API checks it again. */
export function parseDescription(raw: string | undefined): Description {
  const description = raw?.trim() ?? "";
  if (
    description === "" ||
    description.length > MAX_DESCRIPTION_LENGTH ||
    hasControlCharacter(description)
  ) {
    return { ok: false };
  }
  return { ok: true, description };
}
