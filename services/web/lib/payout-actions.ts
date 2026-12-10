"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { postPayout, UnauthorizedError } from "./api/client";
import { requireActive } from "./api/session";
import { parsePayoutAmount } from "./balance-rules";
import { formField } from "./form-data";
import { type PayoutFailure, payoutFailure } from "./payout-errors";
import { stepUpUrl } from "./redirect";

export interface PayoutFormState {
  readonly error?: string;
  /** The payout was made and the page is being refreshed. */
  readonly done?: boolean;
  /**
   * The Idempotency-Key the next attempt must use: the one just used, or a new one when the key
   * is spent. Present with every error that came from the API or from reading the form, so the
   * form never goes on with a spent key.
   */
  readonly key?: string;
  /** A payout may already exist: only the identical request may be sent again. */
  readonly locked?: boolean;
  /** The message is about the amount, so the field can be marked. */
  readonly invalidAmount?: boolean;
}

const MIN_KEY_LENGTH = 16;
const MAX_KEY_LENGTH = 255;
const BALANCE_PATH = "/balance";

const fieldsSchema = z.object({
  amount: z.string(),
  // The Idempotency-Key the dialog was opened with: visible ASCII, as the API requires.
  key: z
    .string()
    .min(MIN_KEY_LENGTH)
    .max(MAX_KEY_LENGTH)
    .regex(/^[\x21-\x7e]+$/),
});

const BAD_FORM = "The form could not be read. Reload the page and try again.";
const BAD_AMOUNT = "Enter an amount in euros such as 10.50, more than zero.";
const STALE_MERCHANT =
  "This page shows a different merchant from the one you are acting for now. Reload the page.";

/**
 * Pays out part of the balance, as the signed-in person. What matters is decided here and never
 * taken from the form: the merchant comes from the session (and the page's own merchant must be
 * the session's, since the cookie is shared by every tab), the currency is the system's, and the
 * amount is read as whole minor units. The API makes the real decisions (role, second factor,
 * what the balance holds); this only asks and reports what it answered, in words written here.
 *
 * A missing or stale second factor is not an error to show: the person is sent to enter a code
 * and brought back to the balance.
 *
 * After a failure the state says what the form must do next with its key, so that a retry cannot
 * pay out twice or pay out something else under a key that already means another.
 */
export async function createPayout(
  shownMerchantId: string,
  previous: PayoutFormState,
  formData: FormData,
): Promise<PayoutFormState> {
  // Once a payout may exist the form stays locked to that request until the key is spent or the
  // payout made: an answer that says nothing about it must not unlock the amount.
  const stillLocked = previous.locked === true;
  const carried: Pick<PayoutFormState, "key" | "locked"> = stillLocked
    ? { key: previous.key, locked: true }
    : {};
  const fields = fieldsSchema.safeParse({
    amount: formField(formData, "amount"),
    key: formField(formData, "key"),
  });
  if (!fields.success || !z.uuid().safeParse(shownMerchantId).success) {
    return { error: BAD_FORM, ...carried };
  }
  const { key } = fields.data;
  const { merchant } = await requireActive();
  if (merchant.merchant_id !== shownMerchantId) {
    return { error: STALE_MERCHANT, key, ...(stillLocked ? { locked: true } : {}) };
  }
  const amountMinor = parsePayoutAmount(fields.data.amount);
  if (amountMinor === undefined) {
    return {
      error: BAD_AMOUNT,
      key,
      invalidAmount: true,
      ...(stillLocked ? { locked: true } : {}),
    };
  }

  let result: Awaited<ReturnType<typeof postPayout>>;
  try {
    result = await postPayout(merchant.merchant_id, amountMinor, key);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }

  // Outside the try: redirect() works by throwing, and must not be caught above.
  if (result.ok) {
    revalidatePath(BALANCE_PATH);
    return { done: true };
  }
  if (result.status === 403 && result.code === "step_up_required") {
    redirect(stepUpUrl(BALANCE_PATH));
  }
  const failure: PayoutFailure = payoutFailure(result.code);
  if (failure.next !== "edit") {
    // A payout row may exist now: let the list behind the dialog show it.
    revalidatePath(BALANCE_PATH);
  }
  return {
    error: failure.message,
    key: failure.next === "fresh" ? crypto.randomUUID() : key,
    locked: failure.next === "same" || (stillLocked && failure.next === "edit"),
    invalidAmount: failure.field === "amount",
  };
}
