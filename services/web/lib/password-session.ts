import "server-only";

import { hasRecentSecondFactor } from "./recent-second-factor";
import { authenticatorState } from "./second-factor";
import { createClient } from "./supabase/server";

/**
 * Where a person stands when they are about to set a new password.
 * - none: no valid session (an expired link, a signed-out browser).
 * - step_up: a session, but it must first show a recent authenticator code.
 * - ready: they may set it.
 */
export type PasswordSession = "none" | "step_up" | "ready";

/**
 * Whether this request may set a new password. The identity provider will not
 * change the password of an account with an authenticator app for a session that
 * has not shown a code, and the dashboard also wants that code to be recent, as
 * for a refund or an erasure. An account with no authenticator has nothing to be
 * asked, and the dashboard makes it set one up before anything else. When it cannot be
 * told whether there is one, the code is asked for: failing closed.
 *
 * The claims are the verified ones (the signature is checked, a stale token is
 * refreshed first), not a cookie read at face value.
 */
export async function passwordSession(): Promise<PasswordSession> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error !== null || data === null) {
    return "none";
  }
  const needsCode =
    (await authenticatorState()) !== "missing" &&
    !hasRecentSecondFactor(data.claims.amr, Date.now());
  return needsCode ? "step_up" : "ready";
}
