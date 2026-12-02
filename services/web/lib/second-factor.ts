import "server-only";

import { cache } from "react";
import { usePreviewFixtures } from "./env";
import { createClient } from "./supabase/server";

/**
 * Whether the signed-in account has an authenticator app set up.
 * - ready: a confirmed app exists.
 * - missing: none does, so the account must add one before anything else.
 * - unavailable: Supabase could not say; treated as not ready, never as ready.
 */
export type AuthenticatorState = "ready" | "missing" | "unavailable";

/**
 * Sign-in is password-only, so until an account adds its authenticator app a
 * stolen password is enough to add the thief's app instead. The dashboard does
 * not open for an account without one: its owner is made to enrol on the first
 * visit, before anyone else can (threat model F5). Asked of Supabase for the
 * request, not read from a cookie. The API's own step-up check stays the
 * enforcement for sensitive actions; this gate is what makes sure the app exists.
 */
export const authenticatorState = cache(async (): Promise<AuthenticatorState> => {
  if (usePreviewFixtures) {
    return "ready";
  }
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error !== null) {
      return "unavailable";
    }
    const confirmed = data.all.some(
      (factor) => factor.factor_type === "totp" && factor.status === "verified",
    );
    return confirmed ? "ready" : "missing";
  } catch {
    return "unavailable";
  }
});
