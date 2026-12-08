"use server";

import { redirect } from "next/navigation";
import { postMerchant, UnauthorizedError } from "./api/client";
import { formField } from "./form-data";
import { merchantFailure } from "./merchant-errors";
import { parseMerchantName } from "./merchant-name";

export interface MerchantActionState {
  readonly error?: string;
  /** What was typed, so the form can show it again: React empties a form after every action. */
  readonly name?: string;
}

/**
 * Makes a merchant for the signed-in person, who becomes its owner. Only the name is read from
 * the form: who the owner is, and that it is no demo, are the API's to decide. The API refuses
 * a person who already belongs to a merchant; a second click then lands on the dashboard, as
 * the first would have.
 */
export async function createMerchant(
  _previous: MerchantActionState,
  formData: FormData,
): Promise<MerchantActionState> {
  const typed = formField(formData, "name");
  const name = parseMerchantName(typed);
  if (!name.ok) {
    return { error: name.message, name: typed };
  }
  let result: Awaited<ReturnType<typeof postMerchant>>;
  try {
    result = await postMerchant(name.name);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }

  // Outside the try: redirect() works by throwing, and must not be caught above.
  if (result.ok) {
    redirect("/payments");
  }
  const failure = merchantFailure(result.status, result.code);
  if (failure.kind === "already_a_member") {
    redirect("/payments");
  }
  if (failure.kind === "terms") {
    redirect("/terms");
  }
  return { error: failure.message, name: name.name };
}
