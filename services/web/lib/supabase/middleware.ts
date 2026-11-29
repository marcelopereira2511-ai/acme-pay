import { type CookieOptions, createServerClient } from "@supabase/ssr";
import type { NextRequest, NextResponse } from "next/server";
import { getSupabaseEnv, hasSupabaseEnv } from "../env";

function harden(options: CookieOptions | undefined): CookieOptions {
  return {
    ...options,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
  };
}

/**
 * Refreshes the Supabase session on every request and keeps the session
 * cookies in sync, following Supabase's SSR guidance: refreshed cookies are
 * written back onto the request (so Server Components in the same request see
 * the new token) and onto the response. httpOnly is forced on.
 *
 * When Supabase is not configured (preview builds), it is a no-op: auth is
 * handled by the fixtures layer instead.
 */
export async function updateSession(
  request: NextRequest,
  /** Builds the pass-through response, so the caller decides which headers it carries. */
  next: () => NextResponse,
): Promise<NextResponse> {
  let response = next();
  if (!hasSupabaseEnv()) {
    return response;
  }

  const env = getSupabaseEnv();
  const supabase = createServerClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = next();
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, harden(options));
          }
        },
      },
    },
  );

  // Touches the auth server and rotates the cookies if needed. Do not run any
  // other logic between creating the client and this call.
  await supabase.auth.getUser();
  return response;
}
