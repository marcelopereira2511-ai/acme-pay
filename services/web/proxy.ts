import type { NextRequest } from "next/server";
import { updateSession } from "./lib/supabase/middleware";

/** Next 16 proxy (formerly middleware): refreshes the Supabase session cookies. */
export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  // Everything except static assets, image optimisation and the health check.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|healthz).*)"],
};
