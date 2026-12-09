/** What a refused or failed action on recovery codes means for the person. */
export type RecoveryFailure =
  /** The second factor is missing or too old: go and enter a code, then come back. */
  | { readonly kind: "step_up" }
  /** Something to tell the person, in words written here and never taken from the API. */
  | { readonly kind: "message"; readonly message: string };

/** What a person is told to wait for, here and in the sign-in step that comes before. */
export const TOO_MANY_ATTEMPTS = "Too many attempts. Wait a minute and try again.";

const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_BAD_GATEWAY = 502;
const HTTP_UNAVAILABLE = 503;

function message(text: string): RecoveryFailure {
  return { kind: "message", message: text };
}

/**
 * What to do about a refused recovery action. Only the status and the error's code are read:
 * the API's own message is never shown, so nothing it says, and nothing a proxy in between
 * invents, reaches the page.
 */
export function recoveryFailure(status: number, code: string): RecoveryFailure {
  if (status === HTTP_FORBIDDEN && code === "step_up_required") {
    return { kind: "step_up" };
  }
  if (status === HTTP_FORBIDDEN && code === "recovery_code_invalid") {
    return message(
      "That recovery code did not work. Check it and try again. Each code works once, and a code you already used is gone.",
    );
  }
  if (status === HTTP_FORBIDDEN && code === "password_required") {
    return message("Your password was not confirmed just now. Enter it again and try once more.");
  }
  if (status === HTTP_UNAVAILABLE && code === "recovery_unavailable") {
    return message(
      "Removing an authenticator is not enabled for this deployment. Whoever runs it can remove the factor in the Supabase panel (Authentication, Users).",
    );
  }
  if (status === HTTP_TOO_MANY_REQUESTS) {
    return message(TOO_MANY_ATTEMPTS);
  }
  if (status === HTTP_BAD_GATEWAY) {
    return message(
      "Your authenticator could not be removed right now, and your recovery code was not used. Try again in a moment.",
    );
  }
  if (status === HTTP_BAD_REQUEST) {
    return message("Enter the recovery code as it was shown to you.");
  }
  if (status === 0 && (code === "network" || code === "unreadable")) {
    // The change may have been made and its answer lost: say what that would mean.
    return message(
      "The answer did not arrive, so it is not known whether it worked. Reload the page: if your recovery codes were replaced, make a new set before relying on any older one; if your authenticator was removed, you will be asked to set a new one up.",
    );
  }
  if (code === "preview_unavailable") {
    return message("This is not available in the preview build.");
  }
  return message("The request could not be completed. Try again.");
}
