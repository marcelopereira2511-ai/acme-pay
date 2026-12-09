import type { Role } from "./api/types";
import { hasControlCharacter } from "./control-characters";
import type { StatusTone } from "./format";

/** What the API allows a merchant, and the table: more is a 409. */
export const MAX_ENDPOINTS = 5;
const MAX_ADDRESS_LENGTH = 2048;

/**
 * Whether the person is offered the webhook endpoints: the roles that hold
 * `webhook_endpoints:manage` in the API. The API and the database decide again; this only keeps
 * the page from offering a screen they would be refused.
 */
export function canManageEndpoints(role: Role): boolean {
  return role === "owner" || role === "admin";
}

const ADDRESS_RULE =
  "Enter the address that should receive the events, starting with https://, with no spaces.";

/**
 * What is wrong with an address typed by a person, in words, or nothing if it can be sent to the
 * API. Only the shape is looked at here: whether the address is on the public internet, and
 * whether the runtime allows plain http, is the API's to say.
 */
export function addressProblem(text: string): string | undefined {
  const address = text.trim();
  const fine =
    address.length >= 1 &&
    address.length <= MAX_ADDRESS_LENGTH &&
    !hasControlCharacter(address) &&
    /^https?:\/\/\S+$/i.test(address);
  return fine ? undefined : ADDRESS_RULE;
}

const FAILURE_TEXT: Readonly<Record<string, string>> = {
  unreachable: "Could not be reached",
  timeout: "Timed out",
  http_status: "The receiver answered with an error",
  redirect: "The receiver redirected (not followed)",
  refused_address: "Address refused",
  disabled: "Endpoint was off",
  internal: "Internal error, will be retried",
};

/**
 * What a delivery's failure word means. A word this page does not know is shown as a plain
 * "Failed", never as it was written: the vocabulary is the API's, and nothing a receiver said
 * ever gets this far.
 */
export function failureText(word: string | null): string {
  if (word === null) {
    return "—";
  }
  return FAILURE_TEXT[word] ?? "Failed";
}

/** The host of an address, which is what to show where its path could be a secret. */
export function hostOf(address: string): string {
  return URL.canParse(address) ? new URL(address).host : address;
}

const DELIVERY_TONES: Readonly<Record<string, StatusTone>> = {
  delivered: "positive",
  pending: "pending",
  failed: "danger",
};

/** The colour of a delivery's status; the word is what carries the meaning. */
export function deliveryTone(status: string): StatusTone {
  return DELIVERY_TONES[status] ?? "neutral";
}
