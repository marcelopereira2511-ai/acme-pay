import "server-only";

import { type CookieOptions, createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { getSupabaseEnv } from "../env";

/**
 * Cookie options forced on every Supabase cookie we write. @supabase/ssr
 * defaults to a JS-readable cookie; the whole session (including the refresh
 * token) is set server-side here instead, with httpOnly on, so a script on the
 * page cannot read it.
 */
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
 * Server-side Supabase client, bound to the request's cookies. Used for
 * sign-in, session refresh and reads; the browser never holds a Supabase
 * client. The session lives in httpOnly cookies, never in localStorage.
 */
export async function createClient() {
  const cookieStore = await cookies();
  const env = getSupabaseEnv();
  return createServerClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          // In a Server Component this throws (cookies are read-only there);
          // that is fine, the proxy refreshes the session instead.
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, harden(options));
            }
          } catch {
            // Called from a Server Component; ignore.
          }
        },
      },
    },
  );
}
