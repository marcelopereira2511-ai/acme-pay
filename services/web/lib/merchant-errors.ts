/** What a refused or failed creation of a merchant means for the person. */
export type MerchantFailure =
  /** The account already belongs to a merchant (a second click, another tab): go to the dashboard. */
  | { readonly kind: "already_a_member" }
  /** The terms are not accepted yet: accept them, then come back. */
  | { readonly kind: "terms" }
  /** Something to tell the person, in words written here and never taken from the API. */
  | { readonly kind: "message"; readonly message: string };

const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;
const HTTP_TOO_MANY_REQUESTS = 429;

function message(text: string): MerchantFailure {
  return { kind: "message", message: text };
}

/** Only the status and the error's code are read; the API's own message is never shown. */
export function merchantFailure(status: number, code: string): MerchantFailure {
  if (status === HTTP_CONFLICT && code === "already_a_member") {
    return { kind: "already_a_member" };
  }
  if (status === HTTP_FORBIDDEN && code === "terms_not_accepted") {
    return { kind: "terms" };
  }
  if (status === HTTP_BAD_REQUEST) {
    return message("That name cannot be used. Enter a name of 1 to 200 characters.");
  }
  if (status === HTTP_TOO_MANY_REQUESTS) {
    return message("Too many attempts. Wait a minute and try again.");
  }
  if (code === "preview_unavailable") {
    return message("This is not available in the preview build.");
  }
  return message("The merchant could not be created. Try again.");
}
