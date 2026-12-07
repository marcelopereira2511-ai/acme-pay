import "server-only";

import { z } from "zod";
import { createClient } from "./supabase/server";

/** Where the person goes once the link has signed them in. Fixed here, never read from the link. */
const RECOVERY_DESTINATION = "/reset-password";
const RECOVERY_TYPE = "recovery";
// Real tokens are a few dozen characters; anything near this is not one.
const MAX_TOKEN_LENGTH = 512;

const tokenSchema = z.string().min(1).max(MAX_TOKEN_LENGTH);

export type EmailLinkOutcome =
  | { readonly kind: "ok"; readonly destination: string }
  | { readonly kind: "invalid" };

const INVALID: EmailLinkOutcome = { kind: "invalid" };
const RECOVERED: EmailLinkOutcome = { kind: "ok", destination: RECOVERY_DESTINATION };

type Auth = Awaited<ReturnType<typeof createClient>>["auth"];

/** Runs the provider's check and turns any refusal, or failure to ask, into "invalid". */
async function viaProvider(
  check: (auth: Auth) => Promise<{ error: unknown }>,
): Promise<EmailLinkOutcome> {
  try {
    const supabase = await createClient();
    const { error } = await check(supabase.auth);
    return error === null ? RECOVERED : INVALID;
  } catch (error) {
    // The kind only: the message of a failed request can carry the link.
    console.error(
      "an e-mail link could not be checked:",
      error instanceof Error ? error.name : "?",
    );
    return INVALID;
  }
}

/**
 * Turns the link in a password-recovery e-mail into a session. Two shapes arrive
 * here: a token hash with its type (the link a project's e-mail template builds,
 * which works from any browser) and a code (the link that comes back through the
 * provider, which needs the browser that asked for it). Only recovery is handled,
 * so no other kind of link can sign anyone in here, and the destination is ours.
 */
export async function completeEmailLink(params: URLSearchParams): Promise<EmailLinkOutcome> {
  const rawHash = params.get("token_hash");
  if (rawHash !== null) {
    const tokenHash = tokenSchema.safeParse(rawHash);
    if (!tokenHash.success || params.get("type") !== RECOVERY_TYPE) {
      return INVALID;
    }
    return viaProvider((auth) =>
      auth.verifyOtp({ type: RECOVERY_TYPE, token_hash: tokenHash.data }),
    );
  }
  const rawCode = params.get("code");
  if (rawCode !== null) {
    const code = tokenSchema.safeParse(rawCode);
    if (!code.success) {
      return INVALID;
    }
    return viaProvider((auth) => auth.exchangeCodeForSession(code.data));
  }
  return INVALID;
}
