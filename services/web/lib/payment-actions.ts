"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { postPayment, UnauthorizedError } from "./api/client";
import { requireActive } from "./api/session";
import { formField } from "./form-data";
import { parseMoneyInput } from "./money-input";
import { MIN_AMOUNT_MINOR, PAYMENT_CURRENCY, parseDescription } from "./payment-create";
import { type PaymentFailure, paymentFailure } from "./payment-errors";

export interface NewPaymentState {
  readonly error?: string;
  /**
   * The Idempotency-Key the next attempt must use: the one just used, or a new one when a
   * payment was recorded under it and is over. Present with every error that came from the API
   * or from reading the form, so the form never goes on with a spent key.
   */
  readonly key?: string;
  /** A payment may already exist: only the identical request may be sent again. */
  readonly locked?: boolean;
  /** The message is about this field, so it can be marked. */
  readonly field?: "amount" | "description";
}

const MIN_KEY_LENGTH = 16;
const MAX_KEY_LENGTH = 255;
const PAYMENTS_PATH = "/payments";

const fieldsSchema = z.object({
  amount: z.string(),
  description: z.string(),
  // The Idempotency-Key the dialog was opened with: visible ASCII, as the API requires.
  key: z
    .string()
    .min(MIN_KEY_LENGTH)
    .max(MAX_KEY_LENGTH)
    .regex(/^[\x21-\x7e]+$/),
});

const BAD_FORM = "The form could not be read. Reload the page and try again.";
const BAD_AMOUNT = "Enter an amount in euros such as 10.50, between 0.50 and 1,000,000.00.";
const BAD_DESCRIPTION =
  "Enter a description of 1 to 255 characters, with no line breaks or invisible characters.";
const STALE_MERCHANT =
  "This page shows a different merchant from the one you are acting for now. Reload the page.";

/**
 * Creates a test-mode payment as the signed-in person. What matters is decided here and never
 * taken from the form: the merchant comes from the session (and the page's own merchant must be
 * the session's, since the cookie is shared by every tab), the currency is the one the system
 * takes, and the amount is read as whole minor units. The API makes the real decisions (role,
 * limits, the provider); this only asks and reports what it answered, in words written here.
 *
 * After a failure the state says what the form must do next with its key: keep it and stay
 * editable (nothing was created), take a new one (a payment was recorded and is over), or lock
 * and send the identical request again (a payment may exist). That is what keeps a retry from
 * creating two payments, or one under a key that already means another.
 */
export async function createPayment(
  shownMerchantId: string,
  previous: NewPaymentState,
  formData: FormData,
): Promise<NewPaymentState> {
  // Once a payment may exist the form stays locked to that request until a payment under its key
  // is over (`fresh`) or made: an answer that says nothing about it (a limit, a stale page, a form
  // that could not be read) must not unlock fields that a retry under the same key must not change.
  const stillLocked = previous.locked === true;
  const carried: Pick<NewPaymentState, "key" | "locked"> = stillLocked
    ? { key: previous.key, locked: true }
    : {};
  const fields = fieldsSchema.safeParse({
    amount: formField(formData, "amount"),
    description: formField(formData, "description"),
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
  const amountMinor = parseMoneyInput(fields.data.amount, PAYMENT_CURRENCY);
  if (amountMinor === undefined || amountMinor < MIN_AMOUNT_MINOR) {
    return { error: BAD_AMOUNT, key, field: "amount", ...(stillLocked ? { locked: true } : {}) };
  }
  const description = parseDescription(fields.data.description);
  if (!description.ok) {
    return {
      error: BAD_DESCRIPTION,
      key,
      field: "description",
      ...(stillLocked ? { locked: true } : {}),
    };
  }

  let result: Awaited<ReturnType<typeof postPayment>>;
  try {
    result = await postPayment(
      merchant.merchant_id,
      { amountMinor, currency: PAYMENT_CURRENCY, description: description.description },
      key,
    );
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }

  // Outside the try: redirect() works by throwing, and must not be caught above.
  if (result.ok) {
    revalidatePath(PAYMENTS_PATH);
    redirect(`${PAYMENTS_PATH}/${result.paymentId}`);
  }
  const failure: PaymentFailure = paymentFailure(result.code);
  if (failure.next !== "edit") {
    // A payment row may exist now: let the list behind the dialog show it.
    revalidatePath(PAYMENTS_PATH);
  }
  return {
    error: failure.message,
    key: failure.next === "fresh" ? crypto.randomUUID() : key,
    locked: failure.next === "same" || (stillLocked && failure.next === "edit"),
  };
}
