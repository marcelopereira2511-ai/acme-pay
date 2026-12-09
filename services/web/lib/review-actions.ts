"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { postReviewAcknowledge, UnauthorizedError } from "./api/client";
import { requireActive } from "./api/session";
import { formField } from "./form-data";
import { stepUpUrl } from "./redirect";
import { reviewMessage } from "./review-errors";
import { noteProblem } from "./review-rules";

export interface ReviewActionState {
  readonly error?: string;
  /** The finding was acknowledged and the page is being refreshed. */
  readonly done?: boolean;
  /** The page was out of date and is being refreshed: the form may be gone when this arrives. */
  readonly stale?: boolean;
}

const REVIEWS_PATH = "/reviews";
const BAD_FORM = "The request could not be read. Reload the page and try again.";
const STALE_MERCHANT =
  "This page shows a different merchant from the one you are acting for now. Reload the page.";
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;

const paymentIdSchema = z.uuid();

/**
 * Acknowledges a finding of the signed-in person's merchant with a note. The merchant comes from
 * the session, never from the form, and the page's own merchant must be the session's (a cookie
 * every tab shares). The API makes the real decisions; this only asks and reports what it
 * answered. A missing or stale second factor is not an error to show: the person is sent to enter
 * a code and brought back to the queue.
 */
export async function acknowledgeReview(
  shownMerchantId: string,
  paymentId: string,
  formData: FormData,
): Promise<ReviewActionState> {
  const id = paymentIdSchema.safeParse(paymentId);
  if (!id.success) {
    return { error: BAD_FORM };
  }
  const typed = formField(formData, "note") ?? "";
  const problem = noteProblem(typed);
  if (problem !== undefined) {
    return { error: problem };
  }
  const { merchant } = await requireActive();
  if (merchant.merchant_id !== shownMerchantId) {
    return { error: STALE_MERCHANT };
  }
  let result: Awaited<ReturnType<typeof postReviewAcknowledge>>;
  try {
    result = await postReviewAcknowledge(merchant.merchant_id, id.data, typed.trim());
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }

  // Outside the try: redirect() works by throwing, and must not be caught above.
  if (result.ok) {
    revalidatePath(REVIEWS_PATH);
    return { done: true };
  }
  if (result.status === HTTP_FORBIDDEN && result.code === "step_up_required") {
    redirect(stepUpUrl(REVIEWS_PATH));
  }
  const stale = [HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_CONFLICT].includes(result.status);
  if (stale) {
    // What the page offered is out of date (acknowledged already, a role changed): show what is
    // there now, so it does not go on offering what is refused.
    revalidatePath(REVIEWS_PATH);
  }
  return { error: reviewMessage(result.status, result.code), ...(stale ? { stale: true } : {}) };
}
