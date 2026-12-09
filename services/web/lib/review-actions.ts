"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { postReviewAcknowledge, UnauthorizedError } from "./api/client";
import { requireActive } from "./api/session";
import { hasControlCharacter } from "./control-characters";
import { formField } from "./form-data";
import { reviewMessage } from "./review-errors";
import { MAX_NOTE_LENGTH } from "./review-rules";

export interface ReviewActionState {
  readonly error?: string;
  /** The finding was acknowledged and the page is being refreshed. */
  readonly done?: boolean;
  /** What was typed, given back when it was refused, so it is not typed again. */
  readonly note?: string;
}

const REVIEWS_PATH = "/reviews";
const BAD_NOTE = "Write a note of 1 to 500 characters on one line, with no hidden characters.";
const BAD_FORM = "The request could not be read. Reload the page and try again.";
const STALE_MERCHANT =
  "This page shows a different merchant from the one you are acting for now. Reload the page.";
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const STALE_STATUSES: readonly number[] = [HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_CONFLICT];

const paymentIdSchema = z.uuid();
const noteSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_NOTE_LENGTH)
  .refine((text) => !hasControlCharacter(text), "a control character");

/**
 * Acknowledges a finding of the signed-in person's merchant with a note. The merchant comes from
 * the session, never from the form, and the page's own merchant must be the session's (a cookie
 * every tab shares). The API makes the real decisions; this only asks and reports what it answered.
 */
export async function acknowledgeReview(
  shownMerchantId: string,
  paymentId: string,
  _previous: ReviewActionState,
  formData: FormData,
): Promise<ReviewActionState> {
  const typed = formField(formData, "note") ?? "";
  const id = paymentIdSchema.safeParse(paymentId);
  if (!id.success) {
    return { error: BAD_FORM, note: typed };
  }
  const note = noteSchema.safeParse(typed);
  if (!note.success) {
    return { error: BAD_NOTE, note: typed };
  }
  const { merchant } = await requireActive();
  if (merchant.merchant_id !== shownMerchantId) {
    return { error: STALE_MERCHANT, note: typed };
  }
  let result: Awaited<ReturnType<typeof postReviewAcknowledge>>;
  try {
    result = await postReviewAcknowledge(merchant.merchant_id, id.data, note.data);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }

  if (result.ok) {
    revalidatePath(REVIEWS_PATH);
    return { done: true };
  }
  if (STALE_STATUSES.includes(result.status)) {
    // What the page offered is out of date (acknowledged already, a role changed): show what is
    // there now, so it does not go on offering what is refused.
    revalidatePath(REVIEWS_PATH);
  }
  return { error: reviewMessage(result.status, result.code), note: typed };
}
