/** The word a person types to show they mean to delete their account. */
export const CONFIRM_WORD = "delete";

/**
 * One rule for the button and for the server, so they cannot drift: a button
 * that is on while the server refuses the word, or the other way round, would
 * be a bug the person meets in the middle of deleting their account.
 */
export function confirmsDeletion(typed: string): boolean {
  return typed.trim().toLowerCase() === CONFIRM_WORD;
}
