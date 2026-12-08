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
import { invitationFailure } from "./invitation-errors";
import { stepUpUrl } from "./redirect";

export interface InvitationActionState {
  readonly error?: string;
  /** The change was made and the page is being refreshed. */
  readonly done?: boolean;
  /** What was typed, so the form can show it again after a refusal: React empties a form after every run. */
  readonly email?: string;
  readonly role?: string;
}

const TEAM_PATH = "/team";
const INVITATIONS_PATH = "/invitations";
const MAX_EMAIL_LENGTH = 254;
const BAD_FORM = "The request could not be read. Reload the page and try again.";
const BAD_FIELDS = "Check the email address and the role, then try again.";
const ALREADY_MEMBER = "That person is a member of this merchant already.";
const STALE_MERCHANT =
  "This page shows a different merchant from the one you are acting for now. Reload the page.";

const inviteSchema = z.object({
  email: z.string().trim().toLowerCase().max(MAX_EMAIL_LENGTH).pipe(z.email()),
  role: z.enum(ROLES),
});
const idSchema = z.uuid();

type Answer = Awaited<ReturnType<typeof deleteInvitation>>;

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
  kept: Pick<InvitationActionState, "email" | "role"> = {},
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
  // What the page offered is out of date (taken back already, a role changed): show what is there.
  revalidatePath(TEAM_PATH);
  const error =
    failure.kind === "message"
      ? failure.message
      : failure.kind === "already_a_member"
        ? ALREADY_MEMBER
        : BAD_FORM;
  return { error, ...kept };
}

/** Invites an address to the signed-in person's merchant, in a role. */
export async function sendInvitation(
  shownMerchantId: string,
  _previous: InvitationActionState,
  formData: FormData,
): Promise<InvitationActionState> {
  const typedEmail = formField(formData, "email");
  const typedRole = formField(formData, "role");
  const kept = { email: typedEmail, role: typedRole };
  const fields = inviteSchema.safeParse({ email: typedEmail, role: typedRole });
  if (!fields.success || !z.uuid().safeParse(shownMerchantId).success) {
    return { error: BAD_FIELDS, ...kept };
  }
  const { email, role } = fields.data;
  return changeInvitations(
    shownMerchantId,
    (merchantId) => postInvitation(merchantId, email, role),
    {
      email,
      role,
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
  return changeInvitations(shownMerchantId, (merchantId) => deleteInvitation(merchantId, id.data));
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
  revalidatePath(INVITATIONS_PATH);
  return { error: failure.kind === "message" ? failure.message : BAD_FORM };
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
