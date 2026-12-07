/** What a refused password change means for the person, whatever the provider's own words. */
export type PasswordFailure =
  /** A recent authenticator code is needed first. */
  | { readonly kind: "step_up" }
  /** The session is gone or was never valid: start again from the beginning. */
  | { readonly kind: "session_lost" }
  | { readonly kind: "message"; readonly message: string };

/** The parts of the provider's error this reads; its message is never shown. */
export interface ProviderError {
  readonly status?: number;
  readonly code?: string;
  readonly message?: string;
  /** The class of the error: the provider's "no session" has a name and no code. */
  readonly name?: string;
}

const HTTP_UNAUTHORIZED = 401;
const HTTP_TOO_MANY_REQUESTS = 429;
// The provider's own words for "there is no session": a 400 that carries no code.
const LOST_SESSION_NAME = "AuthSessionMissingError";
const LOST_SESSION_CODES = new Set([
  "session_not_found",
  "session_expired",
  "no_authorization",
  "bad_jwt",
  "user_not_found",
]);

const SAME_PASSWORD = "Choose a password you have not used before.";
const WEAK_PASSWORD = "That password is too easy to guess. Choose a longer or less common one.";
const WAIT = "Too many attempts. Wait a few minutes and try again.";
const SIGN_IN_AGAIN = "For your security, sign in again and then change your password.";
const TRY_LATER = "The password could not be changed right now. Try again later.";

/**
 * Sorts the provider's refusal into the three things the dashboard does about it.
 * The provider answers "this needs the second level" as 403 `insufficient_aal`,
 * and some releases as a 401 with only that sentence, so the sentence counts too.
 */
export function passwordUpdateFailure(error: ProviderError): PasswordFailure {
  if (error.code === "insufficient_aal" || /AAL2/i.test(error.message ?? "")) {
    return { kind: "step_up" };
  }
  switch (error.code) {
    case "same_password":
      return { kind: "message", message: SAME_PASSWORD };
    case "weak_password":
      return { kind: "message", message: WEAK_PASSWORD };
    case "reauthentication_needed":
    case "reauthentication_not_valid":
      return { kind: "message", message: SIGN_IN_AGAIN };
    case "over_request_rate_limit":
      return { kind: "message", message: WAIT };
    default:
      break;
  }
  if (
    error.status === HTTP_UNAUTHORIZED ||
    LOST_SESSION_CODES.has(error.code ?? "") ||
    error.name === LOST_SESSION_NAME
  ) {
    return { kind: "session_lost" };
  }
  if (error.status === HTTP_TOO_MANY_REQUESTS) {
    return { kind: "message", message: WAIT };
  }
  return { kind: "message", message: TRY_LATER };
}
