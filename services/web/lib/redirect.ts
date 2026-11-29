const DEFAULT_PATH = "/payments";
const STEP_UP_PATH = "/step-up";

// A path on this site: one leading slash, then only characters that can sit in
// a path and a query string. No scheme, no host, no backslash, no whitespace or
// control character, no fragment.
const LOCAL_PATH = /^\/[A-Za-z0-9\-._~%/?=&:@+,;!*'()$[\]]*$/;

/**
 * Where to send a person after an action that took them elsewhere. The value
 * comes from the address bar, so it is untrusted: anything that is not a plain
 * path on this site (another host, a protocol-relative "//host", a backslash
 * trick, a header-splitting newline) is replaced by the fallback. A redirect
 * that obeyed it would let a link on another site bounce people anywhere.
 */
export function safeNextPath(raw: unknown, fallback: string = DEFAULT_PATH): string {
  if (typeof raw !== "string" || raw.startsWith("//") || !LOCAL_PATH.test(raw)) {
    return fallback;
  }
  const path = raw.split("?")[0];
  // Back to the code screen would loop.
  return path === STEP_UP_PATH ? fallback : raw;
}

/** The code screen, told where to return to afterwards. */
export function stepUpUrl(returnTo: string): string {
  return `${STEP_UP_PATH}?next=${encodeURIComponent(safeNextPath(returnTo))}`;
}
