"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { getSiteUrl, usePreviewFixtures } from "./env";
import { formField } from "./form-data";
import { passwordUpdateFailure } from "./password-errors";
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

const emailSchema = z.string().trim().toLowerCase().email();

/** Where each way of setting a password goes when something is missing, and when it works. */
interface Destinations {
  /** The page it was asked from: a code is entered, and the person comes back here. */
  readonly page: string;
  readonly noSession: string;
  readonly done: string;
}

const AFTER_RESET: Destinations = {
  page: "/reset-password",
  noSession: "/forgot-password?link=invalid",
  done: "/payments",
};

const AFTER_CHANGE: Destinations = {
  page: "/account/password",
  noSession: "/login",
  done: "/account?password=changed",
};

/** A refusal at the provider's end: its own error, or no answer at all. */
function isProviderFailure(error: { readonly status?: number }): boolean {
  return error.status === undefined || error.status === 0 || error.status >= HTTP_SERVER_ERROR;
}

/**
 * Sends the person an e-mail with a link to choose a new password. The answer is
 * the same for an address with an account and one without, and for one the provider
 * is limiting, so the form cannot be used to find out who has an account; only a
 * failure at the provider's end, which is the same for every address, says so. A
 * solved proof-of-work challenge is needed first (ADR 0021), as for signing in: it
 * is what keeps this from being a way to fill someone's inbox.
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
  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.resetPasswordForEmail(email.data, {
      redirectTo: `${site}/auth/callback`,
    });
    if (error !== null && isProviderFailure(error)) {
      return { error: SEND_FAILED };
    }
  } catch {
    return { error: SEND_FAILED };
  }
  return { sent: true };
}

/** Ends every other session, so a password changed because of a theft locks the thief out. */
async function endOtherSessions(supabase: Awaited<ReturnType<typeof createClient>>): Promise<void> {
  try {
    await supabase.auth.signOut({ scope: "others" });
  } catch {
    // The password is changed; ending the other sessions is a bonus and must not undo it.
  }
}

async function applyNewPassword(formData: FormData, to: Destinations): Promise<PasswordState> {
  if (usePreviewFixtures) {
    return { error: PREVIEW_UNAVAILABLE };
  }
  const password = formField(formData, "password") ?? "";
  const problem = passwordProblem(password, formField(formData, "confirm") ?? "");
  if (problem !== undefined) {
    return { error: problem };
  }
  const session = await passwordSession();
  if (session === "none") {
    redirect(to.noSession);
  }
  if (session === "step_up") {
    redirect(stepUpUrl(to.page));
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password });
  if (error !== null) {
    const failure = passwordUpdateFailure(error);
    if (failure.kind === "step_up") {
      redirect(stepUpUrl(to.page));
    }
    if (failure.kind === "session_lost") {
      redirect(to.noSession);
    }
    return { error: failure.message };
  }
  await endOtherSessions(supabase);
  redirect(to.done);
}

/**
 * Sets the new password for the person who arrived through the link in the
 * e-mail. The link signed them in; an account with an authenticator app must
 * also show a recent code, so the mailbox alone is not enough to take it over.
 */
export async function setNewPassword(
  _previous: PasswordState,
  formData: FormData,
): Promise<PasswordState> {
  return applyNewPassword(formData, AFTER_RESET);
}

/** Changes the password of the signed-in person, from the account page. */
export async function changePassword(
  _previous: PasswordState,
  formData: FormData,
): Promise<PasswordState> {
  return applyNewPassword(formData, AFTER_CHANGE);
}
