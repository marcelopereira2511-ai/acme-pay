"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { verifyLoginProof } from "./altcha";
import { acceptTerms as acceptTermsApi } from "./api/client";
import { MERCHANT_COOKIE } from "./api/session";
import { usePreviewFixtures } from "./env";
import { createClient } from "./supabase/server";

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

const credentialsSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export interface SignInState {
  readonly error?: string;
}

const PROOF_FAILED =
  "The security check did not pass. Wait for it to finish, then try signing in again.";
const PROOF_UNAVAILABLE = "Signing in is not available right now. Try again later.";

/**
 * Signs in with email and password on the server, so Supabase's session (the
 * access and refresh tokens) is written as httpOnly cookies a page script
 * cannot read. One message for every failure, so it never reveals whether the
 * email exists.
 */
export async function signIn(_previous: SignInState, formData: FormData): Promise<SignInState> {
  const parsed = credentialsSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) {
    return { error: "Enter your email and password." };
  }
  // Before Supabase is asked anything: a guess at a password costs the guesser one
  // solved challenge, and each is good for one attempt (ADR 0021).
  let proven: boolean;
  try {
    proven = await verifyLoginProof(formData.get("altcha"));
  } catch (error) {
    // Not configured (no secret, or too short a one): the operator needs to know,
    // the person only needs to know it is not their doing. The name, never the value.
    const kind = error instanceof Error ? error.name : "?";
    console.error("sign-in proof of work is unavailable:", kind);
    return { error: PROOF_UNAVAILABLE };
  }
  if (!proven) {
    return { error: PROOF_FAILED };
  }
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) {
    return { error: "Those credentials did not match. Check your email and password." };
  }
  redirect("/payments");
}

/** Switches the active merchant by setting a cookie the API reads via a header. */
export async function selectMerchant(merchantId: string): Promise<void> {
  const id = z.uuid().parse(merchantId);
  const store = await cookies();
  store.set(MERCHANT_COOKIE, id, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ONE_YEAR_SECONDS,
  });
  redirect("/payments");
}

/** Records acceptance of the current Terms of Service, then enters the app. */
export async function acceptTerms(version: string): Promise<void> {
  await acceptTermsApi(version);
  redirect("/payments");
}

/** Ends the session and returns to sign-in. */
export async function signOut(): Promise<void> {
  const store = await cookies();
  store.delete(MERCHANT_COOKIE);
  if (!usePreviewFixtures) {
    const supabase = await createClient();
    await supabase.auth.signOut();
  }
  redirect("/login");
}
