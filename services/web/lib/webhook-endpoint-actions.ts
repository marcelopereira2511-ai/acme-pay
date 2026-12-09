"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import {
  type AccountResult,
  deleteWebhookEndpoint,
  patchWebhookEndpoint,
  postDeliveryResend,
  postEndpointRotation,
  postEndpointTest,
  postWebhookEndpoint,
  type SecretResult,
  UnauthorizedError,
} from "./api/client";
import { requireActive } from "./api/session";
import { formField } from "./form-data";
import { stepUpUrl } from "./redirect";
import { endpointMessage } from "./webhook-endpoint-errors";
import { addressProblem } from "./webhook-endpoint-rules";

export interface EndpointActionState {
  readonly error?: string;
  /** The change was made and the page is being refreshed. */
  readonly done?: boolean;
  /** The page was out of date and is being refreshed: what made the request may be gone when this arrives. */
  readonly stale?: boolean;
  /** A secret that was made now. It is shown once, by whoever holds this answer, and kept nowhere else. */
  readonly secret?: {
    readonly endpointId: string;
    readonly secret: string;
    readonly version: number;
  };
}

const ENDPOINTS_PATH = "/endpoints";
const BAD_FORM = "The request could not be read. Reload the page and try again.";
const STALE_MERCHANT =
  "This page shows a different merchant from the one you are acting for now. Reload the page.";
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const STALE_STATUSES: readonly number[] = [HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_CONFLICT];

const idSchema = z.uuid();

/**
 * Asks the API for one change as the signed-in person, for the merchant of the session (never one
 * from the form: a cookie every tab shares, so the page's merchant must be the session's). The API
 * makes the real decisions; this only asks and reports what it answered. A missing or old second
 * factor is not an error to show: the person is sent to enter a code and brought back. A success
 * and a stale page both refresh the screens of the endpoints.
 */
async function perform(
  shownMerchantId: string,
  call: (merchantId: string) => Promise<AccountResult | SecretResult>,
): Promise<EndpointActionState> {
  const { merchant } = await requireActive();
  if (merchant.merchant_id !== shownMerchantId) {
    return { error: STALE_MERCHANT };
  }
  let result: AccountResult | SecretResult;
  try {
    result = await call(merchant.merchant_id);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }

  // Outside the try: redirect() works by throwing, and must not be caught above.
  if (result.ok) {
    revalidatePath(ENDPOINTS_PATH, "layout");
    return "secret" in result
      ? {
          done: true,
          secret: {
            endpointId: result.endpointId,
            secret: result.secret,
            version: result.secretVersion,
          },
        }
      : { done: true };
  }
  if (result.status === HTTP_FORBIDDEN && result.code === "step_up_required") {
    redirect(stepUpUrl(ENDPOINTS_PATH));
  }
  // An answer that never came, or could not be read: the change may have been made (an endpoint
  // that exists with no secret shown). Show what is there now, so it is not made twice.
  const lost = result.status === 0 && (result.code === "unreadable" || result.code === "network");
  const stale = lost || STALE_STATUSES.includes(result.status);
  if (stale) {
    // What the page offered is out of date (removed, a role changed, the limit reached): show what
    // is there now, so it does not go on offering what is refused.
    revalidatePath(ENDPOINTS_PATH, "layout");
  }
  return {
    error: endpointMessage(result.status, result.code),
    ...(stale ? { stale: true } : {}),
  };
}

function withId(
  id: string,
  run: (valid: string) => Promise<EndpointActionState>,
): Promise<EndpointActionState> {
  const parsed = idSchema.safeParse(id);
  return parsed.success ? run(parsed.data) : Promise.resolve({ error: BAD_FORM });
}

/** Registers an address. The secret of the new endpoint comes back in the answer, once. */
export async function addEndpoint(
  shownMerchantId: string,
  formData: FormData,
): Promise<EndpointActionState> {
  const typed = formField(formData, "url") ?? "";
  const problem = addressProblem(typed);
  if (problem !== undefined) {
    return { error: problem };
  }
  return perform(shownMerchantId, (merchantId) => postWebhookEndpoint(merchantId, typed.trim()));
}

/** Turns an endpoint on or off. */
export async function setEndpointEnabled(
  shownMerchantId: string,
  endpointId: string,
  enabled: boolean,
): Promise<EndpointActionState> {
  return withId(endpointId, (id) =>
    perform(shownMerchantId, (merchantId) => patchWebhookEndpoint(merchantId, id, { enabled })),
  );
}

/** Makes a new secret for an endpoint, which comes back in the answer, once. */
export async function rotateEndpointSecret(
  shownMerchantId: string,
  endpointId: string,
): Promise<EndpointActionState> {
  return withId(endpointId, (id) =>
    perform(shownMerchantId, (merchantId) => postEndpointRotation(merchantId, id)),
  );
}

/** Removes an endpoint and its history. */
export async function removeEndpoint(
  shownMerchantId: string,
  endpointId: string,
): Promise<EndpointActionState> {
  return withId(endpointId, (id) =>
    perform(shownMerchantId, (merchantId) => deleteWebhookEndpoint(merchantId, id)),
  );
}

/** Queues a test delivery. */
export async function sendEndpointTest(
  shownMerchantId: string,
  endpointId: string,
): Promise<EndpointActionState> {
  return withId(endpointId, (id) =>
    perform(shownMerchantId, (merchantId) => postEndpointTest(merchantId, id)),
  );
}

/** Queues a copy of a delivery to be sent again. */
export async function resendDelivery(
  shownMerchantId: string,
  endpointId: string,
  deliveryId: string,
): Promise<EndpointActionState> {
  return withId(endpointId, () =>
    withId(deliveryId, (delivery) =>
      perform(shownMerchantId, (merchantId) => postDeliveryResend(merchantId, delivery)),
    ),
  );
}
