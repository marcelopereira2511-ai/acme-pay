import type { Role } from "./api/types";
import { hasControlCharacter } from "./control-characters";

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

const NOTE_RULE =
  "The note must be 1 to 500 characters on one line, with a letter or a digit, and no hidden characters.";
const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * What is wrong with a note, in words, or nothing if it will do. The API's rule: trimmed, 1 to 500
 * characters, printable (no line break, no hidden character) and with something a person can read.
 */
export function noteProblem(text: string): string | undefined {
  const note = text.trim();
  const fine =
    note.length >= 1 &&
    Array.from(note).length <= MAX_NOTE_LENGTH &&
    !hasControlCharacter(note) &&
    HAS_LETTER_OR_DIGIT.test(note);
  return fine ? undefined : NOTE_RULE;
}
