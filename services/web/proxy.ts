import { type NextRequest, NextResponse } from "next/server";
import { buildContentSecurityPolicy, createNonce } from "./lib/csp";
import { updateSession } from "./lib/supabase/middleware";

/**
 * Next 16 proxy (formerly middleware). Two jobs on every page request: give it
 * a Content-Security-Policy with a fresh nonce, and refresh the Supabase
 * session cookies.
 */
export async function proxy(request: NextRequest) {
  const nonce = createNonce();
  const policy = buildContentSecurityPolicy({
    nonce,
    development: process.env.NODE_ENV === "development",
  });

  // The page reads the nonce from the request's own policy header, so both are
  // set here and any value the client sent is overwritten, never trusted. The
  // headers are rebuilt on each call because the session refresh may have
  // changed the request's cookies in between.
  const next = (): NextResponse => {
    const headers = new Headers(request.headers);
    headers.set("content-security-policy", policy);
    return NextResponse.next({ request: { headers } });
  };

  const response = await updateSession(request, next);
  response.headers.set("content-security-policy", policy);
  return response;
}

export const config = {
  // Everything except static assets, image optimisation and the health check. Each
  // exclusion is anchored: a bare prefix would also skip /healthzx or /_next/staticfoo,
  // which would then get no policy and no session refresh.
  matcher: ["/((?!_next/static/|_next/image$|favicon\\.ico$|healthz$).*)"],
};
