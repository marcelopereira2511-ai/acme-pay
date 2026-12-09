import type { Role } from "./api/types";

/** The longest note the API takes (the table's limit too). */
export const MAX_NOTE_LENGTH = 500;

/**
 * Whether the person is offered the review queue: the roles that hold `reviews:read` in the API.
 * The API and the database decide again; this only keeps the page from offering a screen they
 * would be refused.
 */
export function canSeeReviews(role: Role): boolean {
  return role === "owner" || role === "admin" || role === "analyst";
}

/** Whether the person is offered to acknowledge a finding: the roles that hold `reviews:acknowledge`. */
export function canAcknowledgeReview(role: Role): boolean {
  return role === "owner" || role === "admin";
}
