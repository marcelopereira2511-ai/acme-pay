import type { Role } from "./api/types";

/** How much of the provider's event id the page shows, as the table does for the copy button. */
export const SHORT_EVENT_ID_LENGTH = 10;

export function shortEventId(providerEventId: string): string {
  return providerEventId.slice(0, SHORT_EVENT_ID_LENGTH);
}

/**
 * Whether the person is offered to send a failed event back to the worker: the roles that hold
 * `webhooks:retry` in the API. The API and the database decide again; this only keeps the page
 * from offering what they would refuse.
 */
export function canRetryWebhook(role: Role): boolean {
  return role === "owner" || role === "admin";
}

/** Only an event the worker has set aside as failed can be sent back; the rest are the worker's. */
export function isRetryable(status: string): boolean {
  return status === "failed";
}
