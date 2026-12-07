/** What a refused or failed change of the team means for the person. */
export type TeamFailure =
  /** The second factor is missing or too old: go and enter a code, then come back. */
  | { readonly kind: "step_up" }
  /** Something to tell the person, in words written here and never taken from the API. */
  | { readonly kind: "message"; readonly message: string };

const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_TOO_MANY_REQUESTS = 429;

function message(text: string): TeamFailure {
  return { kind: "message", message: text };
}

/**
 * What to do about a refused change of the team. Only the status and the error's
 * code are read: the API's own message is never shown, so nothing it says, and
 * nothing a proxy in between invents, reaches the page.
 */
export function teamFailure(status: number, code: string): TeamFailure {
  if (status === HTTP_FORBIDDEN && code === "step_up_required") {
    return { kind: "step_up" };
  }
  if (status === HTTP_FORBIDDEN && code === "demo_read_only") {
    return message("The demo merchant's team cannot be changed.");
  }
  if (status === HTTP_FORBIDDEN) {
    return message("You are not allowed to do that for this member.");
  }
  if (status === HTTP_NOT_FOUND) {
    return message("This member was not found. They may have been removed already.");
  }
  if (status === HTTP_TOO_MANY_REQUESTS) {
    return message("Too many attempts. Wait a minute and try again.");
  }
  if (code === "preview_unavailable") {
    return message("This is not available in the preview build.");
  }
  return message("The request could not be completed. Try again.");
}
