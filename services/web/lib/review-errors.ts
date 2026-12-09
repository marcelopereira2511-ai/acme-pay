const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_TOO_MANY_REQUESTS = 429;

/**
 * What a refused or failed acknowledgement means for the person, in words written here. Only the
 * status and the error's code are read: the API's own message is never shown, so nothing it says,
 * and nothing a proxy in between invents, reaches the page.
 */
export function reviewMessage(status: number, code: string): string {
  if (status === HTTP_CONFLICT && code === "already_acknowledged") {
    return "Someone acknowledged this finding already. The page shows their note.";
  }
  if (status === HTTP_NOT_FOUND) {
    return "This finding was not found.";
  }
  if (status === HTTP_FORBIDDEN) {
    return "You are not allowed to acknowledge this finding.";
  }
  if (status === HTTP_BAD_REQUEST) {
    return "The note must be 1 to 500 characters on one line, with no hidden characters.";
  }
  if (status === HTTP_TOO_MANY_REQUESTS) {
    return "Too many attempts. Wait a minute and try again.";
  }
  if (code === "preview_unavailable") {
    return "This is not available in the preview build.";
  }
  return "The request could not be completed. Try again.";
}
