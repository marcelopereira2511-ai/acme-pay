"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { getSiteUrl, usePreviewFixtures } from "./env";
import { formField } from "./form-data";
import { passwordUpdateFailure } from "./password-errors";
import { CHANGE_FLOW, INVITE_FLOW, type PasswordFlow, RESET_FLOW } from "./password-flows";
import { passwordProblem } from "./password-policy";
import { passwordSession } from "./password-session";
import { proofProblem } from "./proof-gate";
import { stepUpUrl } from "./redirect";
import { createClient } from "./supabase/server";

export interface ResetRequestState {
  readonly error?: string;
  /** The same for every address: whether it has an account is never said. */
  readonly sent?: boolean;
}

export interface PasswordState {
  readonly error?: string;
}

const PREVIEW_UNAVAILABLE = "This is not available in the preview build, which has no sign-in.";
const RESET_UNAVAILABLE = "Resetting a password is not available right now. Try again later.";
const SEND_FAILED = "We could not send the e-mail right now. Try again later.";
const HTTP_SERVER_ERROR = 500;

// Every answer to a request for a link takes at least this long. The provider sends the
// e-mail while it answers, and only for an address that has an account, so a quick answer
// would tell. It narrows that difference and does not remove it: how long an e-mail takes
// was not measured.
const MIN_RESET_MS = 1500;

const emailSchema = z.string().trim().toLowerCase().email();

/** A refusal at the provider's end: its own error, or no answer at all. */
function isProviderFailure(error: { readonly status?: number }): boolean {
  return error.status === undefined || error.status === 0 || error.status >= HTTP_SERVER_ERROR;
}

function waitUntilElapsed(since: number, atLeastMs: number): Promise<void> {
  const remaining = atLeastMs - (Date.now() - since);
  return remaining > 0
    ? new Promise((resolve) => setTimeout(resolve, remaining))
    : Promise.resolve();
}

/**
 * Asks the provider to send the e-mail. Its deletions of cookies are dropped: on a
 * refusal it would delete the PKCE verifier it had just written, and the response would
 * then carry different cookies from one for an address it accepted, which tells who has
 * an account (ADR 0029).
 */
async function askForLink(email: string, site: string): Promise<"asked" | "failed"> {
  try {
    const supabase = await createClient({ dropCookieDeletions: true });
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${site}/auth/callback`,
    });
    return error !== null && isProviderFailure(error) ? "failed" : "asked";
  } catch {
    return "failed";
  }
}

/**
 * Sends the person an e-mail with a link to choose a new password. The answer is
 * the same for an address with an account and one without, and for one the provider
 * is limiting, so the form cannot be used to find out who has an account; only a
 * failure at the provider's end, which is the same for every address, says so. A
 * solved proof-of-work challenge is needed first (ADR 0021), as for signing in.
 *
 * The link's address comes from the site's configuration, never from the request.
 */
export async function requestPasswordReset(
  _previous: ResetRequestState,
  formData: FormData,
): Promise<ResetRequestState> {
  if (usePreviewFixtures) {
    return { error: PREVIEW_UNAVAILABLE };
  }
  const email = emailSchema.safeParse(formField(formData, "email"));
  if (!email.success) {
    return { error: "Enter your email address." };
  }
  const problem = await proofProblem(formData.get("altcha"), RESET_UNAVAILABLE);
  if (problem !== undefined) {
    return { error: problem };
  }
  let site: string;
  try {
    site = getSiteUrl();
  } catch (error) {
    console.error("password reset is unavailable:", error instanceof Error ? error.name : "?");
    return { error: RESET_UNAVAILABLE };
  }
  const started = Date.now();
  const outcome = await askForLink(email.data, site);
  await waitUntilElapsed(started, MIN_RESET_MS);
  return outcome === "failed" ? { error: SEND_FAILED } : { sent: true };
}

/**
 * Asks the provider to end every other session of the person, so that a password changed
 * because of a theft cannot be renewed by whoever has the old one. Whether it worked is
 * returned and shown, and it is not more than that: a session that is open right now
 * keeps the access token it already holds until it expires.
 */
async function endOtherSessions(
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<boolean> {
  try {
    const { error } = await supabase.auth.signOut({ scope: "others" });
    if (error === null) {
      return true;
    }
    console.error("the other sessions could not be ended:", error.name);
  } catch (error) {
    // The password is changed; ending the other sessions must not undo it.
    console.error(
      "the other sessions could not be ended:",
      error instanceof Error ? error.name : "?",
    );
  }
  return false;
}

async function applyNewPassword(formData: FormData, flow: PasswordFlow): Promise<PasswordState> {
  if (usePreviewFixtures) {
    return { error: PREVIEW_UNAVAILABLE };
  }
  const password = formField(formData, "password") ?? "";
  const problem = passwordProblem(password, formField(formData, "confirm") ?? "");
  if (problem !== undefined) {
    return { error: problem };
  }
  const session = await passwordSession({
    codeWithoutAuthenticator: flow.codeWithoutAuthenticator,
  });
  if (session === "none") {
    redirect(flow.noSession);
  }
  if (session === "step_up") {
    redirect(stepUpUrl(flow.page));
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password });
  if (error !== null) {
    const failure = passwordUpdateFailure(error);
    if (failure.kind === "step_up") {
      redirect(stepUpUrl(flow.page));
    }
    if (failure.kind === "session_lost") {
      redirect(flow.noSession);
    }
    return { error: failure.message };
  }
  redirect(flow.done(await endOtherSessions(supabase)));
}

/**
 * Sets the new password for the person who arrived through the link in the
 * e-mail. The link signed them in, at the level of a password; an account with an
 * authenticator app must also show a recent code, so the mailbox alone cannot change
 * the password of such an account.
 */
export async function setNewPassword(
  _previous: PasswordState,
  formData: FormData,
): Promise<PasswordState> {
  return applyNewPassword(formData, RESET_FLOW);
}

/**
 * Sets the first password of a person who arrived through the link in an invitation e-mail,
 * and sends them on to their invitations. The same rules as for the recovery link.
 */
export async function setPasswordFromInvitation(
  _previous: PasswordState,
  formData: FormData,
): Promise<PasswordState> {
  return applyNewPassword(formData, INVITE_FLOW);
}

/** Changes the password of the signed-in person, from the account page. */
export async function changePassword(
  _previous: PasswordState,
  formData: FormData,
): Promise<PasswordState> {
  return applyNewPassword(formData, CHANGE_FLOW);
}
