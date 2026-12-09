import "server-only";

import { z } from "zod";
import { createClient } from "./supabase/server";

/** Where the person goes once the link has signed them in. Fixed here, never read from the link. */
const RECOVERY_DESTINATION = "/reset-password";
const INVITE_DESTINATION = "/welcome";
const RECOVERY_TYPE = "recovery";
const INVITE_TYPE = "invite";
// Real tokens are a few dozen characters; anything near this is not one.
const MAX_TOKEN_LENGTH = 512;

const tokenSchema = z.string().min(1).max(MAX_TOKEN_LENGTH);

export type EmailLinkOutcome =
  | { readonly kind: "ok"; readonly destination: string }
  | { readonly kind: "invalid" };

const INVALID: EmailLinkOutcome = { kind: "invalid" };
const RECOVERED: EmailLinkOutcome = { kind: "ok", destination: RECOVERY_DESTINATION };
const INVITED: EmailLinkOutcome = { kind: "ok", destination: INVITE_DESTINATION };

type Auth = Awaited<ReturnType<typeof createClient>>["auth"];

/** The provider's code for a refusal, which is safe to log; its message can carry the link. */
function codeOf(error: unknown): string {
  const code = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  return typeof code === "string" ? code : "?";
}

/**
 * What kind of link the provider says a code came from. It is not in the library's
 * types, but it is in what comes back: the library keeps it with the verifier that it
 * wrote when the request was made.
 */
function redirectTypeOf(data: unknown): unknown {
  return typeof data === "object" && data !== null ? Reflect.get(data, "redirectType") : undefined;
}

/** Runs the provider's check and turns any refusal, or failure to ask, into "invalid". */
async function viaProvider(
  check: (auth: Auth) => Promise<{ error: unknown }>,
  success: EmailLinkOutcome = RECOVERED,
): Promise<EmailLinkOutcome> {
  try {
    const supabase = await createClient();
    const { error } = await check(supabase.auth);
    if (error === null) {
      return success;
    }
    // Why an operator is told, so that a link that always fails can be looked into: the
    // code, never the message.
    console.warn("an e-mail link was refused:", codeOf(error));
    return INVALID;
  } catch (error) {
    console.error(
      "an e-mail link could not be checked:",
      error instanceof Error ? error.name : "?",
    );
    return INVALID;
  }
}

/**
 * Turns the link in a password-recovery or an invitation e-mail into a session. Two shapes arrive
 * here: a token hash with its type (the link a project's e-mail template builds,
 * which works from any browser) and a code (the link that comes back through the
 * provider, which needs the browser that asked for it). Only recovery and invitation are handled, so no
 * other kind of link can sign anyone in here: a token hash must say one of the two, and a code
 * must have been asked for as a recovery (an invitation is asked for by the project's own
 * administrator, never by this browser, so it can only come as a token hash). The destination is ours.
 */
export async function completeEmailLink(params: URLSearchParams): Promise<EmailLinkOutcome> {
  const rawHash = params.get("token_hash");
  if (rawHash !== null) {
    const tokenHash = tokenSchema.safeParse(rawHash);
    const type = params.get("type");
    if (!tokenHash.success) {
      return INVALID;
    }
    // Two kinds of link sign anyone in here, and each must say so: a recovery (a new password
    // for an account that exists) and an invitation (a first password for the account the
    // provider made for an address). Anything else, including a type spelled another way, is not
    // for this door.
    if (type === RECOVERY_TYPE) {
      return viaProvider((auth) =>
        auth.verifyOtp({ type: RECOVERY_TYPE, token_hash: tokenHash.data }),
      );
    }
    if (type === INVITE_TYPE) {
      return viaProvider(
        (auth) => auth.verifyOtp({ type: INVITE_TYPE, token_hash: tokenHash.data }),
        INVITED,
      );
    }
    return INVALID;
  }
  const rawCode = params.get("code");
  if (rawCode !== null) {
    const code = tokenSchema.safeParse(rawCode);
    if (!code.success) {
      return INVALID;
    }
    return viaProvider(async (auth) => {
      const result = await auth.exchangeCodeForSession(code.data);
      if (result.error === null && redirectTypeOf(result.data) !== RECOVERY_TYPE) {
        // A session made by some other kind of link is not for this door: end it here.
        await auth.signOut({ scope: "local" });
        return { error: new Error("not a recovery link") };
      }
      return result;
    });
  }
  return INVALID;
}
