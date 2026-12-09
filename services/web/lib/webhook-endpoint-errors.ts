const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_UNAVAILABLE = 503;

/**
 * What a refused or failed change of a webhook endpoint means for the person, in words written
 * here. Only the status and the error's code are read: the API's own message is never shown, so
 * nothing it says, and nothing a proxy in between invents, reaches the page, and an address that
 * was refused is never repeated.
 */
export function endpointMessage(status: number, code: string): string {
  if (status === HTTP_UNPROCESSABLE && code === "invalid_endpoint_url") {
    return "That address cannot be used. It must be a public https address, with no user name or password, and not one of this machine or a private network.";
  }
  if (status === HTTP_CONFLICT && code === "endpoint_limit") {
    return "A merchant can have five endpoints at most. Remove one before adding another.";
  }
  if (status === HTTP_CONFLICT && code === "too_many_pending") {
    return "This endpoint already has too many deliveries waiting. Try again once some have been sent.";
  }
  if (status === HTTP_UNAVAILABLE && code === "endpoint_busy") {
    return "The endpoint is in use at this moment and nothing was removed. Try again in a moment.";
  }
  if (status === HTTP_FORBIDDEN && code === "demo_read_only") {
    return "The demo merchant is read-only: nothing can be changed here.";
  }
  if (status === HTTP_FORBIDDEN) {
    return "You are not allowed to do this.";
  }
  if (status === HTTP_NOT_FOUND) {
    return "This endpoint was not found. It may have been removed.";
  }
  if (status === HTTP_BAD_REQUEST) {
    return "The request was not valid. Reload the page and try again.";
  }
  if (status === HTTP_TOO_MANY_REQUESTS) {
    return "Too many attempts. Wait a minute and try again.";
  }
  if (code === "unreadable" || code === "network") {
    return "The answer was lost, so the change may have been made. Reload the page; if the endpoint is listed, rotate its secret to get one.";
  }
  if (code === "preview_unavailable") {
    return "This is not available in the preview build.";
  }
  return "The request could not be completed. Try again.";
}
