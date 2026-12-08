/** What a refused or failed action on invitations means for the person. */
export type InvitationFailure =
  /** The second factor is missing or too old: go and enter a code, then come back. */
  | { readonly kind: "step_up" }
  /** The terms are not accepted yet: accept them first. */
  | { readonly kind: "terms" }
  /** The account already belongs to the merchant (a second click, another tab). */
  | { readonly kind: "already_a_member" }
  /** Something to tell the person, in words written here and never taken from the API. */
  | { readonly kind: "message"; readonly message: string };

const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_GONE = 410;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_BAD_GATEWAY = 502;
const HTTP_UNAVAILABLE = 503;

function message(text: string): InvitationFailure {
  return { kind: "message", message: text };
}

const CONFLICTS: Readonly<Record<string, string>> = {
  already_registered: "That address already has an account, so it cannot be invited from here.",
  already_a_member: "That person is a member of this merchant already.",
  already_invited: "That person is invited already. Revoke the invitation to send another.",
};

/**
 * What to do about a refused invitation action. Only the status and the error's code are read:
 * the API's own message is never shown, so nothing it says, and nothing a proxy in between
 * invents, reaches the page.
 */
export function invitationFailure(status: number, code: string): InvitationFailure {
  if (status === HTTP_FORBIDDEN && code === "step_up_required") {
    return { kind: "step_up" };
  }
  if (status === HTTP_FORBIDDEN && code === "terms_not_accepted") {
    return { kind: "terms" };
  }
  if (status === HTTP_CONFLICT && code === "already_a_member") {
    return { kind: "already_a_member" };
  }
  if (status === HTTP_CONFLICT) {
    return message(CONFLICTS[code] ?? "That cannot be done in the state things are in now.");
  }
  if (status === HTTP_UNAVAILABLE && code === "invitations_unavailable") {
    return message("Invitations are not enabled for this deployment.");
  }
  if (status === HTTP_TOO_MANY_REQUESTS && code === "invitation_limit") {
    return message("This merchant has sent its invitations for today. Try again tomorrow.");
  }
  if (status === HTTP_TOO_MANY_REQUESTS) {
    return message("Too many attempts. Wait a minute and try again.");
  }
  if (status === HTTP_BAD_GATEWAY) {
    return message("The invitation could not be sent. Try again in a moment.");
  }
  if (status === HTTP_GONE) {
    return message("This invitation is no longer open.");
  }
  if (status === HTTP_NOT_FOUND) {
    return message("This invitation was not found. It may have been taken back already.");
  }
  if (status === HTTP_FORBIDDEN && code === "demo_read_only") {
    return message("The demo merchant's team cannot be changed.");
  }
  if (status === HTTP_FORBIDDEN) {
    return message("You are not allowed to do that.");
  }
  if (status === HTTP_BAD_REQUEST) {
    return message("Check the email address and the role, then try again.");
  }
  if (code === "preview_unavailable") {
    return message("This is not available in the preview build.");
  }
  return message("The request could not be completed. Try again.");
}
