"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { postWebhookRetry, UnauthorizedError } from "./api/client";
import { requireActive } from "./api/session";
import { webhookRetryMessage } from "./webhook-errors";

export interface WebhookActionState {
  readonly error?: string;
  /** The event was sent back and the page is being refreshed. */
  readonly done?: boolean;
  /** The page was out of date and is being refreshed: the button may be gone when this arrives. */
  readonly stale?: boolean;
}

const INBOX_PATH = "/inbox";
const BAD_FORM = "The request could not be read. Reload the page and try again.";
const STALE_MERCHANT =
  "This page shows a different merchant from the one you are acting for now. Reload the page.";
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const STALE_STATUSES: readonly number[] = [HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_CONFLICT];

// The inbox id is a bigint the API hands out as text. Anything else is not one of its ids.
const eventIdSchema = z.string().regex(/^\d{1,19}$/);

/**
 * Sends a failed event of the signed-in person's merchant back to the worker. The merchant comes
 * from the session, never from the form, and the page's own merchant must be the session's (a
 * cookie every tab shares: a person who has switched merchant in another tab must not act on this
 * one's from a page that shows the first). The API makes the real decisions; this only asks and
 * reports what it answered.
 */
export async function retryWebhook(
  shownMerchantId: string,
  eventId: string,
): Promise<WebhookActionState> {
  const id = eventIdSchema.safeParse(eventId);
  if (!id.success) {
    return { error: BAD_FORM };
  }
  const { merchant } = await requireActive();
  if (merchant.merchant_id !== shownMerchantId) {
    return { error: STALE_MERCHANT };
  }
  let result: Awaited<ReturnType<typeof postWebhookRetry>>;
  try {
    result = await postWebhookRetry(merchant.merchant_id, id.data);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }

  if (result.ok) {
    revalidatePath(INBOX_PATH);
    return { done: true };
  }
  const stale = STALE_STATUSES.includes(result.status);
  if (stale) {
    // What the page offered is out of date (already sent back, deleted, a role changed): show what
    // is there now, so it does not go on offering what is refused.
    revalidatePath(INBOX_PATH);
  }
  return {
    error: webhookRetryMessage(result.status, result.code),
    ...(stale ? { stale: true } : {}),
  };
}
