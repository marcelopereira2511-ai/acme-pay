"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { CONFIRM_WORD, confirmsDeletion } from "./account-confirm";
import { erasureFailure } from "./account-errors";
import { postErasure, UnauthorizedError } from "./api/client";
import { MERCHANT_COOKIE } from "./api/session";
import { usePreviewFixtures } from "./env";
import { formField } from "./form-data";
import { stepUpUrl } from "./redirect";
import { createClient } from "./supabase/server";

export interface DeleteAccountState {
  readonly error?: string;
  /** Pressing the button again can help (nothing is lost by asking twice). */
  readonly retry?: boolean;
}

const ACCOUNT_PATH = "/account";

/**
 * Ends this browser's session without asking the identity provider anything it
 * would refuse: the person was just deleted there, so it may well not know the
 * session any more. The cookies are what matter, and they are cleared either way.
 */
async function endSessionHere(): Promise<void> {
  const store = await cookies();
  store.delete(MERCHANT_COOKIE);
  if (usePreviewFixtures) {
    return;
  }
  try {
    const supabase = await createClient();
    await supabase.auth.signOut({ scope: "local" });
  } catch {
    // Nothing to do: the session is gone with the user.
  }
}

/**
 * Deletes the signed-in person's own account. Who is never taken from the form:
 * the API reads it from the token, and the form carries only the word the
 * person typed to show they meant it. The API makes the real decisions (second
 * factor, last owner); this asks and reports what it answered.
 *
 * A missing or stale second factor is not an error to show: the person is sent
 * to enter a code and brought back here.
 */
export async function deleteAccount(
  _previous: DeleteAccountState,
  formData: FormData,
): Promise<DeleteAccountState> {
  if (!confirmsDeletion(formField(formData, "confirm") ?? "")) {
    return { error: `Type "${CONFIRM_WORD}" to confirm.` };
  }

  let result: Awaited<ReturnType<typeof postErasure>>;
  try {
    result = await postErasure();
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }

  // Outside the try: redirect() works by throwing, and must not be caught above.
  if (result.ok) {
    await endSessionHere();
    redirect("/login?erased=1");
  }
  const failure = erasureFailure(result.status, result.code);
  if (failure.kind === "step_up") {
    redirect(stepUpUrl(ACCOUNT_PATH));
  }
  return { error: failure.message, retry: failure.retry };
}
