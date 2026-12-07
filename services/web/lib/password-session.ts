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

export interface PasswordSessionOptions {
  /** Ask for a code even from an account that has no authenticator app yet (it sets one up). */
  readonly codeWithoutAuthenticator: boolean;
}

/**
 * Whether this request may set a new password. The identity provider will not
 * change the password of an account with an authenticator app for a session that
 * has not shown a code, and the dashboard also wants that code to be recent, as
 * for a refund or an erasure, and at the second level, as the API checks. An
 * account with no authenticator has nothing to be asked when the proof is the
 * mailbox (the e-mailed link) and is asked, and sent to set one up, otherwise.
 * When it cannot be told whether there is one, the code is asked for: failing closed.
 *
 * The claims are the verified ones (the signature is checked, a stale token is
 * refreshed first), not a cookie read at face value.
 */
export async function passwordSession(options: PasswordSessionOptions): Promise<PasswordSession> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error !== null || data === null) {
    return "none";
  }
  const { claims } = data;
  if (claims.aal === "aal2" && hasRecentSecondFactor(claims.amr, Date.now())) {
    return "ready";
  }
  const noAuthenticatorToAsk =
    !options.codeWithoutAuthenticator && (await authenticatorState()) === "missing";
  return noAuthenticatorToAsk ? "ready" : "step_up";
}
