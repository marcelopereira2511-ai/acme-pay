const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_TOO_MANY_REQUESTS = 429;

/**
 * What a refused or failed send-back means for the person, in words written here. Only the status
 * and the error's code are read: the API's own message is never shown, so nothing it says, and
 * nothing a proxy in between invents, reaches the page.
 */
export function webhookRetryMessage(status: number, code: string): string {
  if (status === HTTP_CONFLICT && code === "not_failed") {
    return "This event is no longer failed: the worker has it or has handled it. The page shows where it is now.";
  }
  if (status === HTTP_NOT_FOUND) {
    return "This event was not found. It may have been deleted.";
  }
  if (status === HTTP_FORBIDDEN) {
    return "You are not allowed to retry this event.";
  }
  if (status === HTTP_TOO_MANY_REQUESTS) {
    return "Too many attempts. Wait a minute and try again.";
  }
  if (code === "preview_unavailable") {
    return "This is not available in the preview build.";
  }
  return "The request could not be completed. Try again.";
}
