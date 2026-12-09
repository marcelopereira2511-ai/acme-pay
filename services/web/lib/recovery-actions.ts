"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { postAuthenticatorRecovery, postRecoveryCodes, UnauthorizedError } from "./api/client";
import { createAttemptLimiter } from "./attempt-limit";
import { usePreviewFixtures } from "./env";
import { formField } from "./form-data";
import { recoveryFailure } from "./recovery-errors";
import { stepUpUrl } from "./redirect";
import { createClient } from "./supabase/server";

export interface RecoveryCodesState {
  readonly error?: string;
  /** The new codes, to show once. Never kept on this server. */
  readonly codes?: readonly string[];
}

export interface RecoverState {
  readonly error?: string;
  /** What the refusal is about, so that field is marked. */
  readonly field?: "password" | "code";
  /** The code as it was typed, given back because the form is emptied after every run. */
  readonly code?: string;
}

const CODES_PATH = "/account/recovery-codes";
const AFTER_RECOVERY = "/set-up-authenticator";
const MAX_CODE_LENGTH = 64;
// Longer than any password the identity provider takes; a bound, not a policy.
const MAX_PASSWORD_LENGTH = 1024;
const HTTP_BAD_REQUEST = 400;
const HTTP_TOO_MANY_REQUESTS = 429;
const SECONDS_PER_MINUTE = 60;
const MS_PER_MINUTE = 60_000;
const BAD_FIELDS = "Enter your password and one recovery code.";
const WRONG_PASSWORD = "That password did not match.";
const UNAVAILABLE = "Sign-in is not available right now. Try again in a moment.";
const PREVIEW = "This is not available in the preview build.";
const NOT_COMPLETED = "The request could not be completed. Try again.";
const NO_ADDRESS = "This account has no e-mail address to confirm the password with.";

// Per person, in this process, as for the code check (ADR 0015): every person reaches the identity
// provider through this server's one address, so a person trying passwords here must not use up
// what everybody shares. A wrong password and a wrong code each count.
const MAX_ATTEMPTS = 5;
const ATTEMPTS_WINDOW_MS = 10 * MS_PER_MINUTE;
const attempts = createAttemptLimiter({ max: MAX_ATTEMPTS, windowMs: ATTEMPTS_WINDOW_MS });

const recoverSchema = z.object({
  password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
  code: z.string().trim().min(1).max(MAX_CODE_LENGTH),
});

/**
 * Makes a new set of recovery codes for the signed-in person and gives them back to be shown
 * once. They need a recent authenticator code, so a person who has none is sent to enter one and
 * brought back here; the codes are what stands in for the app when it is lost, and only the app
 * may make them.
 */
export async function createRecoveryCodes(
  _previous: RecoveryCodesState,
): Promise<RecoveryCodesState> {
  let result: Awaited<ReturnType<typeof postRecoveryCodes>>;
  try {
    result = await postRecoveryCodes();
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }

  // Outside the try: redirect() works by throwing, and must not be caught above.
  if (result.ok) {
    return { codes: result.codes };
  }
  const failure = recoveryFailure(result.status, result.code);
  if (failure.kind === "step_up") {
    redirect(stepUpUrl(CODES_PATH));
  }
  return { error: failure.message };
}

function waitMessage(seconds: number): string {
  const minutes = Math.ceil(seconds / SECONDS_PER_MINUTE);
  return `Too many attempts. Wait ${minutes} ${minutes === 1 ? "minute" : "minutes"} and try again.`;
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** The signed-in person, or a trip to sign-in. Asked of the identity provider, not read from a cookie. */
async function currentPerson(
  supabase: Supabase,
): Promise<{ readonly id: string; readonly email: string | undefined }> {
  const { data, error } = await supabase.auth.getUser();
  if (error !== null || data.user === null) {
    redirect("/login");
  }
  return { id: data.user.id, email: data.user.email };
}

/**
 * Confirms the password with the identity provider, which stamps it into the session the API
 * will read, so "a password typed just now" is a fact the API can check and not a claim made here.
 * Gives back what to show, or nothing when the password was right.
 */
async function confirmPassword(
  supabase: Supabase,
  email: string,
  password: string,
): Promise<RecoverState | undefined> {
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error === null) {
    return undefined;
  }
  if (error.status === HTTP_BAD_REQUEST) {
    return { error: WRONG_PASSWORD, field: "password" };
  }
  if (error.status === HTTP_TOO_MANY_REQUESTS) {
    return { error: "Too many attempts. Wait a minute and try again." };
  }
  return { error: UNAVAILABLE };
}

/**
 * Spends a recovery code to have the person's authenticator app removed (ADR 0036). The password
 * is confirmed first, with the identity provider, so a wrong password spends nothing; then the API
 * checks the code and asks the provider to remove the factor, and the person is sent to set a new
 * app up, which the dashboard asks of an account that has none. Nothing here is a decision: the
 * API refuses a password that was not typed just now and a code that is not the person's.
 */
export async function recoverAuthenticator(
  _previous: RecoverState,
  formData: FormData,
): Promise<RecoverState> {
  if (usePreviewFixtures) {
    return { error: PREVIEW };
  }
  const fields = recoverSchema.safeParse({
    password: formField(formData, "password"),
    code: formField(formData, "code"),
  });
  if (!fields.success) {
    return { error: BAD_FIELDS };
  }
  const { password, code } = fields.data;

  const supabase = await createClient();
  const person = await currentPerson(supabase);
  if (person.email === undefined) {
    return { error: NO_ADDRESS };
  }
  const wait = attempts.waitSeconds(person.id);
  if (wait > 0) {
    return { error: waitMessage(wait), code };
  }
  attempts.record(person.id);

  const refused = await confirmPassword(supabase, person.email, password);
  if (refused !== undefined) {
    return { ...refused, code };
  }

  let result: Awaited<ReturnType<typeof postAuthenticatorRecovery>>;
  try {
    result = await postAuthenticatorRecovery(code);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }

  // Outside the try: redirect() works by throwing, and must not be caught above.
  if (result.ok) {
    attempts.reset(person.id);
    redirect(AFTER_RECOVERY);
  }
  const failure = recoveryFailure(result.status, result.code);
  if (failure.kind === "step_up") {
    // This route never asks for an authenticator code (the person has lost it), so there is no
    // screen to send them to: the same words as any failure that cannot be explained.
    return { error: NOT_COMPLETED, code };
  }
  const aboutTheCode = result.status === 403 && result.code === "recovery_code_invalid";
  return { error: failure.message, code, ...(aboutTheCode ? { field: "code" as const } : {}) };
}
