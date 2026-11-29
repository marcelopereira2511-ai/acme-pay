"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getPaymentDetail, postRefund, UnauthorizedError } from "./api/client";
import { requireActive } from "./api/session";
import { REFUND_REASONS } from "./api/types";
import { formField } from "./form-data";
import { parseMoneyInput } from "./money-input";
import { stepUpUrl } from "./redirect";
import { type RefundFailure, refundFailure } from "./refund-errors";

export interface RefundFormState {
  readonly error?: string;
  /** The refund was made and the page is being refreshed. */
  readonly done?: boolean;
  /**
   * The Idempotency-Key the next attempt must use: the one just used, or a new
   * one when a refund was recorded under it and is over. Always present with an
   * error that came from the API, so the form never goes on with a spent key.
   */
  readonly key?: string;
  /** A refund may already exist: only the identical request may be sent again. */
  readonly locked?: boolean;
  /** The message is about the amount, so the field can be marked. */
  readonly invalidAmount?: boolean;
}

const MIN_KEY_LENGTH = 16;
const MAX_KEY_LENGTH = 255;

const fieldsSchema = z.object({
  amount: z.string(),
  reason: z.enum(REFUND_REASONS).optional(),
  // The Idempotency-Key the dialog was opened with: visible ASCII, as the API requires.
  key: z
    .string()
    .min(MIN_KEY_LENGTH)
    .max(MAX_KEY_LENGTH)
    .regex(/^[\x21-\x7e]+$/),
});

const NOT_FOUND = "This payment was not found.";
const BAD_AMOUNT = "Enter an amount such as 10.50, no more than what is left to refund.";
const BAD_FORM = "The form could not be read. Reload the page and try again.";

/**
 * Refunds part or all of a payment, as the signed-in person. Everything that
 * matters is decided here and never taken from the form: the merchant comes from
 * the session, the currency from the payment itself, and the amount is read as
 * whole minor units. The API makes the real decisions (role, second factor,
 * what is left to refund); this only asks and reports what it answered.
 *
 * A missing or stale second factor is not an error to show: the person is sent
 * to enter a code and brought back to this payment.
 *
 * After a failure the state says what the form must do next: keep the same key
 * and stay editable (nothing was created), take a new key (a refund was
 * recorded and is over), or lock and resend the identical request (a refund may
 * exist). That is what keeps a retry from refunding twice or from refunding a
 * different amount under a key that already means another.
 */
export async function refundPayment(
  paymentId: string,
  _previous: RefundFormState,
  formData: FormData,
): Promise<RefundFormState> {
  if (!z.uuid().safeParse(paymentId).success) {
    return { error: NOT_FOUND };
  }
  const fields = fieldsSchema.safeParse({
    amount: formField(formData, "amount"),
    reason: formField(formData, "reason") || undefined,
    key: formField(formData, "key"),
  });
  if (!fields.success) {
    return { error: BAD_FORM };
  }
  const { amount, reason, key } = fields.data;

  const { merchant } = await requireActive();
  const path = `/payments/${paymentId}`;
  let failure: RefundFailure;
  try {
    const payment = await getPaymentDetail(merchant.merchant_id, paymentId);
    if (payment === undefined) {
      return { error: NOT_FOUND, key };
    }
    const amountMinor = parseMoneyInput(amount, payment.currency);
    if (amountMinor === undefined) {
      return { error: BAD_AMOUNT, key, invalidAmount: true };
    }

    const result = await postRefund(merchant.merchant_id, paymentId, { amountMinor, reason }, key);
    if (result.ok) {
      revalidatePath(path);
      return { done: true };
    }
    failure = refundFailure(result.status, result.code);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }

  // Outside the try: redirect() works by throwing, and must not be caught above.
  if (failure.kind === "step_up") {
    redirect(stepUpUrl(path));
  }
  if (failure.next !== "edit") {
    // A refund row may exist now: let the list behind the dialog show it.
    revalidatePath(path);
  }
  return {
    error: failure.message,
    key: failure.next === "fresh" ? crypto.randomUUID() : key,
    locked: failure.next === "same",
    invalidAmount: failure.field === "amount",
  };
}
