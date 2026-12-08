"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import {
  answerInvitation,
  deleteInvitation,
  postInvitation,
  UnauthorizedError,
} from "./api/client";
import { requireActive } from "./api/session";
import { ROLES } from "./api/types";
import { formField } from "./form-data";
import { type InvitationFailure, invitationFailure } from "./invitation-errors";
import { stepUpUrl } from "./redirect";

export interface InvitationActionState {
  readonly error?: string;
  /** The change was made and the page is being refreshed. */
  readonly done?: boolean;
  /** The refusal is about the address (not valid, has an account, invited already): mark that field. */
  readonly field?: "email";
}

const TEAM_PATH = "/team";
const INVITATIONS_PATH = "/invitations";
const MAX_EMAIL_LENGTH = 254;
const BAD_FORM = "The request could not be read. Reload the page and try again.";
const BAD_FIELDS = "Check the email address and the role, then try again.";
const ALREADY_MEMBER = "That person is a member of this merchant already.";
const STALE_MERCHANT =
  "This page shows a different merchant from the one you are acting for now. Reload the page.";

// What the answer to a refusal says about the state of things: the page is out of date (a role
// changed, taken back already, answered already), and showing what is there now is the remedy.
// A transient failure (a limit, the provider down, the network) changes nothing to show.
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_GONE = 410;
const HTTP_BAD_REQUEST = 400;
const STALE_STATUSES: readonly number[] = [
  HTTP_FORBIDDEN,
  HTTP_NOT_FOUND,
  HTTP_CONFLICT,
  HTTP_GONE,
];

const inviteSchema = z.object({
  email: z.string().trim().toLowerCase().max(MAX_EMAIL_LENGTH).pipe(z.email()),
  role: z.enum(ROLES),
});
const idSchema = z.uuid();

type Answer = Awaited<ReturnType<typeof deleteInvitation>>;

function messageOf(failure: InvitationFailure): string {
  if (failure.kind === "message") {
    return failure.message;
  }
  return failure.kind === "already_a_member" ? ALREADY_MEMBER : BAD_FORM;
}

/**
 * Asks the API for a change of the merchant's invitations as the signed-in person. The merchant
 * comes from the session, never from the form, and the page's own merchant must be the session's
 * (a cookie every tab shares: a person who has switched merchant in another tab must not change
 * this one's from a page that shows the first). The API makes the real decisions; this only asks
 * and reports what it answered. A missing or stale second factor is not an error to show: the
 * person is sent to enter a code and brought back.
 */
async function changeInvitations(
  shownMerchantId: string,
  call: (merchantId: string) => Promise<Answer>,
  options: { readonly aboutTheAddress: boolean },
): Promise<InvitationActionState> {
  const { merchant } = await requireActive();
  if (merchant.merchant_id !== shownMerchantId) {
    return { error: STALE_MERCHANT };
  }
  let result: Answer;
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
    revalidatePath(TEAM_PATH);
    return { done: true };
  }
  const failure = invitationFailure(result.status, result.code);
  if (failure.kind === "step_up") {
    redirect(stepUpUrl(TEAM_PATH));
  }
  if (failure.kind === "terms") {
    redirect("/terms");
  }
  if (STALE_STATUSES.includes(result.status)) {
    revalidatePath(TEAM_PATH);
  }
  const aboutAddress =
    options.aboutTheAddress &&
    (result.status === HTTP_CONFLICT || result.status === HTTP_BAD_REQUEST);
  return { error: messageOf(failure), ...(aboutAddress ? { field: "email" as const } : {}) };
}

/** Invites an address to the signed-in person's merchant, in a role. */
export async function sendInvitation(
  shownMerchantId: string,
  _previous: InvitationActionState,
  formData: FormData,
): Promise<InvitationActionState> {
  const fields = inviteSchema.safeParse({
    email: formField(formData, "email"),
    role: formField(formData, "role"),
  });
  if (!fields.success || !idSchema.safeParse(shownMerchantId).success) {
    return { error: BAD_FIELDS, field: "email" };
  }
  const { email, role } = fields.data;
  return changeInvitations(
    shownMerchantId,
    (merchantId) => postInvitation(merchantId, email, role),
    {
      aboutTheAddress: true,
    },
  );
}

/** Takes back an invitation of the signed-in person's merchant. */
export async function revokeInvitation(
  shownMerchantId: string,
  invitationId: string,
  _previous: InvitationActionState,
): Promise<InvitationActionState> {
  const id = idSchema.safeParse(invitationId);
  if (!id.success || !idSchema.safeParse(shownMerchantId).success) {
    return { error: BAD_FORM };
  }
  return changeInvitations(shownMerchantId, (merchantId) => deleteInvitation(merchantId, id.data), {
    aboutTheAddress: false,
  });
}

/** What an answer to the person's own invitation leads to. */
async function answer(
  invitationId: string,
  verb: "accept" | "decline",
): Promise<InvitationActionState> {
  const id = idSchema.safeParse(invitationId);
  if (!id.success) {
    return { error: BAD_FORM };
  }
  let result: Answer;
  try {
    result = await answerInvitation(id.data, verb);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }

  if (result.ok) {
    if (verb === "accept") {
      redirect("/payments");
    }
    revalidatePath(INVITATIONS_PATH);
    return { done: true };
  }
  const failure = invitationFailure(result.status, result.code);
  if (failure.kind === "already_a_member") {
    // A second click, or another tab: the person is in, so go where the first click would have gone.
    redirect("/payments");
  }
  if (failure.kind === "terms") {
    redirect("/terms");
  }
  if (failure.kind === "step_up") {
    redirect(stepUpUrl(INVITATIONS_PATH));
  }
  if (STALE_STATUSES.includes(result.status)) {
    revalidatePath(INVITATIONS_PATH);
  }
  return { error: messageOf(failure) };
}

/** Accepts an invitation made for the signed-in person, and goes on to the dashboard. */
export async function acceptInvitation(
  invitationId: string,
  _previous: InvitationActionState,
): Promise<InvitationActionState> {
  return answer(invitationId, "accept");
}

/** Declines an invitation made for the signed-in person. */
export async function declineInvitation(
  invitationId: string,
  _previous: InvitationActionState,
): Promise<InvitationActionState> {
  return answer(invitationId, "decline");
}
