// A nonce is placed inside a response header, so it must not be able to carry a
// quote, a semicolon or a space out of its directive.
const NONCE_PATTERN = /^[A-Za-z0-9+/=_-]{16,}$/;
const NONCE_BYTES = 16;

/** 128 random bits, base64-encoded. A fresh one for every request. */
export function createNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  return btoa(String.fromCharCode(...bytes));
}

interface PolicyOptions {
  readonly nonce: string;
  /** React reads stack traces through eval in development; never in production. */
  readonly development: boolean;
}

/**
 * The Content-Security-Policy of a dashboard page.
 *
 * Scripts and style elements run only from this origin or with this request's
 * nonce, so markup injected into a page cannot run code. Style *attributes*
 * stay allowed (`style-src-attr`): the bar widths and Radix positioning use
 * them, and an attribute cannot execute anything. The browser never calls the
 * API or Supabase itself (the server does), so `connect-src` is this origin.
 *
 * `upgrade-insecure-requests` is left out on purpose: this process is also
 * served over plain http on a laptop, where an upgrade would break every asset.
 * With 'strict-dynamic', modern browsers ignore 'self' in `script-src`, so the
 * policy is stricter than it reads: only scripts carrying the nonce, and what
 * they load, run.
 */
export function buildContentSecurityPolicy({ nonce, development }: PolicyOptions): string {
  if (!NONCE_PATTERN.test(nonce)) {
    throw new Error("The nonce is not safe to place in a header");
  }
  const scriptSources = ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'"];
  if (development) {
    scriptSources.push("'unsafe-eval'");
  }
  return [
    "default-src 'self'",
    `script-src ${scriptSources.join(" ")}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    // The proof-of-work worker is a script bundled from this origin. 'strict-dynamic'
    // makes browsers ignore 'self' in script-src, so workers are named on their own.
    "worker-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
