import { completeEmailLink } from "../../../lib/email-link";

const HTTP_TEMPORARY_REDIRECT = 307;
const INVALID_LINK_PATH = "/forgot-password?link=invalid";
const NO_STORE = "no-store";

// Per person and per moment: never prerendered, never shared between people.
export const dynamic = "force-dynamic";

const HTTP_METHOD_NOT_ALLOWED = 405;

/**
 * A redirect with a relative address, on purpose: one built from the request is
 * built from the address the server was started on, which in a container is
 * 0.0.0.0 and behind a balancer an internal name, not where the person is.
 */
function redirectTo(path: string): Response {
  return new Response(null, {
    status: HTTP_TEMPORARY_REDIRECT,
    headers: { location: path, "cache-control": NO_STORE },
  });
}

/**
 * Where the link in a password-recovery e-mail lands. It is a GET another site
 * (the mail client, the provider) sends the person to, so it cannot refuse a
 * cross-site request the way the export does: the one-time token in the link
 * is the credential. It signs the person in and goes on to the page where they
 * choose a new password; whatever else the link carries is ignored, so it
 * cannot send anyone anywhere else.
 */
export async function GET(request: Request): Promise<Response> {
  const outcome = await completeEmailLink(new URL(request.url).searchParams);
  return redirectTo(outcome.kind === "ok" ? outcome.destination : INVALID_LINK_PATH);
}

/**
 * Next answers a HEAD by running the GET, and a link checker or a prefetcher that only
 * wanted to look at the address would then spend the one-time token. A HEAD gets nothing.
 */
export function HEAD(): Response {
  return new Response(null, {
    status: HTTP_METHOD_NOT_ALLOWED,
    headers: { allow: "GET", "cache-control": NO_STORE },
  });
}
