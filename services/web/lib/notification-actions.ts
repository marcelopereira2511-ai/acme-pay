"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { postNotificationRead, postNotificationsReadAll, UnauthorizedError } from "./api/client";
import { requireActive } from "./api/session";

export interface NotificationActionState {
  readonly error?: string;
  /** It was marked read and the page is being refreshed. */
  readonly done?: boolean;
  /** The page was out of date and is being refreshed. */
  readonly stale?: boolean;
}

const BAD_FORM = "The request could not be read. Reload the page and try again.";
const STALE_MERCHANT =
  "This page shows a different merchant from the one you are acting for now. Reload the page.";
const NOT_FOUND = "This notification was not found. The page is being refreshed.";
const FAILED = "The request could not be completed. Try again.";
const PREVIEW = "This is not available in the preview build.";
const HTTP_NOT_FOUND = 404;
const MAX_BIGINT = 9223372036854775807n;

// A notification's id is a bigint the API hands out as text. One check: a second one after a
// failed pattern would throw on text that is only badly written.
const idSchema = z
  .string()
  .refine((value) => /^\d{1,19}$/.test(value) && BigInt(value) <= MAX_BIGINT);

type Result = Awaited<ReturnType<typeof postNotificationRead>>;

/**
 * Marks what the signed-in person was told of as read, for the merchant of the session (never one
 * from the form, and the page's must be the session's). Marking is the person's own and harmless:
 * it asks for no second factor. The layout shows the unread count, so every page is refreshed.
 */
async function mark(
  shownMerchantId: string,
  call: (merchantId: string) => Promise<Result>,
): Promise<NotificationActionState> {
  const { merchant } = await requireActive();
  if (merchant.merchant_id !== shownMerchantId) {
    return { error: STALE_MERCHANT };
  }
  let result: Result;
  try {
    result = await call(merchant.merchant_id);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }
  if (result.ok) {
    revalidatePath("/", "layout");
    return { done: true };
  }
  if (result.status === HTTP_NOT_FOUND) {
    revalidatePath("/", "layout");
    return { error: NOT_FOUND, stale: true };
  }
  return { error: result.code === "preview_unavailable" ? PREVIEW : FAILED };
}

/** Marks one notification read. */
export async function markNotificationRead(
  shownMerchantId: string,
  id: string,
): Promise<NotificationActionState> {
  const valid = idSchema.safeParse(id);
  if (!valid.success) {
    return { error: BAD_FORM };
  }
  return mark(shownMerchantId, (merchantId) => postNotificationRead(merchantId, valid.data));
}

/** Marks every notification of the person, for this merchant, read. */
export async function markAllNotificationsRead(
  shownMerchantId: string,
): Promise<NotificationActionState> {
  return mark(shownMerchantId, (merchantId) => postNotificationsReadAll(merchantId));
}
