"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { createAttemptLimiter } from "./attempt-limit";
import { formField } from "./form-data";
import { safeNextPath } from "./redirect";
import { TWO_FACTOR_UNAVAILABLE } from "./step-up-messages";
import { createClient } from "./supabase/server";

export interface EnrolmentState {
  readonly error?: string;
  readonly factorId?: string;
  /** An SVG image as a data: address, to show as a picture. */
  readonly qrCode?: string;
  /** The same secret as text, for an app that cannot scan. Shown once, never kept. */
  readonly secret?: string;
}

export interface CodeState {
  readonly error?: string;
}

const HTTP_UNAUTHORIZED = 401;
const HTTP_TOO_MANY_REQUESTS = 429;
const ISSUER = "Acme Pay";
const NAME_SUFFIX_LENGTH = 8;
const SVG_DATA_PREFIX = "data:image/svg+xml";
const SECONDS_PER_MINUTE = 60;
const MS_PER_MINUTE = 60_000;

// Per person, in this process. Supabase limits by address, and every person
// reaches it through this server's one address, so without these a single user
// hammering the code check would use up the budget everybody shares. They also
// bound guessing one account's code. Per instance until the cloud deployment
// moves them to the shared Redis (ADR 0015).
const MAX_WRONG_CODES = 5;
const WRONG_CODES_WINDOW_MS = 5 * MS_PER_MINUTE;
const MAX_ENROLMENTS = 3;
const ENROLMENTS_WINDOW_MS = 10 * MS_PER_MINUTE;
const wrongCodes = createAttemptLimiter({ max: MAX_WRONG_CODES, windowMs: WRONG_CODES_WINDOW_MS });
const enrolments = createAttemptLimiter({ max: MAX_ENROLMENTS, windowMs: ENROLMENTS_WINDOW_MS });

const codeSchema = z.object({
  // ASCII digits only: a full-width or Arabic-Indic digit is not a code.
  code: z.string().regex(/^[0-9]{6}$/),
  factorId: z.uuid(),
});

function waitMessage(seconds: number): string {
  const minutes = Math.ceil(seconds / SECONDS_PER_MINUTE);
  return `Too many attempts. Wait ${minutes} ${minutes === 1 ? "minute" : "minutes"} and try again.`;
}

/**
 * The signed-in person, or a trip to sign-in. Asked of Supabase rather than read
 * from the cookie, so a forged or expired session is caught here.
 */
async function currentUserId(supabase: Awaited<ReturnType<typeof createClient>>): Promise<string> {
  const { data, error } = await supabase.auth.getUser();
  if (error !== null || data.user === null) {
    redirect("/login");
  }
  return data.user.id;
}

/**
 * Starts adding an authenticator app to the account. The server asks Supabase,
 * so the browser never talks to it and the session never leaves its httpOnly
 * cookies. Returns the QR code and the secret to show once; neither is stored
 * here. A factor that was started and never confirmed is cleared first, so
 * trying again does not pile them up. An account that already has a confirmed
 * factor is refused: adding another is not something to do from a button.
 *
 * Known limit: an account with no factor can add one from a session that has
 * only a password, so someone who steals the password could add their own app
 * before the owner does. The dashboard now makes the owner set the app up on
 * the first visit (ADR 0019), which leaves a window only before that visit;
 * Supabase's enrolment emails are the other half and are a project setting.
 */
export async function startEnrolment(_previous: EnrolmentState): Promise<EnrolmentState> {
  const supabase = await createClient();
  const userId = await currentUserId(supabase);
  const wait = enrolments.waitSeconds(userId);
  if (wait > 0) {
    return { error: waitMessage(wait) };
  }
  enrolments.record(userId);

  const listed = await supabase.auth.mfa.listFactors();
  if (listed.error !== null) {
    return { error: TWO_FACTOR_UNAVAILABLE };
  }
  const totp = listed.data.all.filter((factor) => factor.factor_type === "totp");
  if (totp.some((factor) => factor.status === "verified")) {
    return { error: "Two-factor authentication is already set up for this account." };
  }
  for (const stale of totp) {
    const removed = await supabase.auth.mfa.unenroll({ factorId: stale.id });
    if (removed.error !== null) {
      return { error: TWO_FACTOR_UNAVAILABLE };
    }
  }

  const enrolled = await supabase.auth.mfa.enroll({
    factorType: "totp",
    issuer: ISSUER,
    friendlyName: `${ISSUER} ${crypto.randomUUID().slice(0, NAME_SUFFIX_LENGTH)}`,
  });
  // The picture is shown with an <img>, so it must be an image and nothing else.
  if (enrolled.error !== null || !enrolled.data.totp.qr_code.startsWith(SVG_DATA_PREFIX)) {
    return { error: TWO_FACTOR_UNAVAILABLE };
  }
  return {
    factorId: enrolled.data.id,
    qrCode: enrolled.data.totp.qr_code,
    secret: enrolled.data.totp.secret,
  };
}

/**
 * Checks the six-digit code from the authenticator app. Supabase issues the
 * session again at the higher assurance level, which the server writes back as
 * httpOnly cookies, and the API then accepts sensitive actions for a few
 * minutes. Then back to where the person was, if that is a page on this site.
 * One message for a wrong code, whatever the reason; an expired session is sent
 * to sign-in instead, and a person who has been wrong too often waits.
 */
export async function verifyCode(_previous: CodeState, formData: FormData): Promise<CodeState> {
  const parsed = codeSchema.safeParse({
    code: formField(formData, "code"),
    factorId: formField(formData, "factorId"),
  });
  if (!parsed.success) {
    return { error: "Enter the 6-digit code from your authenticator app." };
  }

  const supabase = await createClient();
  const userId = await currentUserId(supabase);
  const wait = wrongCodes.waitSeconds(userId);
  if (wait > 0) {
    return { error: waitMessage(wait) };
  }

  const { error } = await supabase.auth.mfa.challengeAndVerify(parsed.data);
  if (error !== null) {
    if (error.status === HTTP_UNAUTHORIZED) {
      redirect("/login");
    }
    if (error.status === HTTP_TOO_MANY_REQUESTS) {
      return { error: "Too many attempts. Wait a minute and try again." };
    }
    wrongCodes.record(userId);
    return { error: "That code did not match. Check the app and try again." };
  }
  wrongCodes.reset(userId);
  redirect(safeNextPath(formField(formData, "next")));
}
