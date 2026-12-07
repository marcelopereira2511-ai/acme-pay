"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { deleteTeamMember, patchTeamRole, type TeamResult, UnauthorizedError } from "./api/client";
import { requireActive } from "./api/session";
import { ROLES } from "./api/types";
import { formField } from "./form-data";
import { stepUpUrl } from "./redirect";
import { teamFailure } from "./team-errors";

export interface TeamActionState {
  readonly error?: string;
  /** The change was made and the page is being refreshed. */
  readonly done?: boolean;
}

const TEAM_PATH = "/team";
const BAD_FORM = "The request could not be read. Reload the page and try again.";
const STALE_MERCHANT =
  "This page shows a different merchant from the one you are acting for now. Reload the page.";
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;

const roleChangeSchema = z.object({
  merchantId: z.uuid(),
  userId: z.uuid(),
  role: z.enum(ROLES),
});
const memberSchema = z.object({ merchantId: z.uuid(), userId: z.uuid() });

/**
 * Makes a change of the team as the signed-in person. The merchant comes from the
 * session, never from the form, and the API makes the real decisions (role, second
 * factor, who may touch an owner); this only asks and reports what it answered.
 * A missing or stale second factor is not an error to show: the person is sent to
 * enter a code and brought back to the team page.
 *
 * The merchant the page showed is sent along and must be the one in the session. The
 * session's merchant is a cookie that every tab shares: a person who has since switched
 * to another merchant in another tab would otherwise change that one's team, through a
 * member id that happens to be in both, from a page that shows the first.
 */
async function changeTeam(
  shownMerchantId: string,
  call: (merchantId: string) => Promise<TeamResult>,
): Promise<TeamActionState> {
  const { merchant } = await requireActive();
  if (merchant.merchant_id !== shownMerchantId) {
    return { error: STALE_MERCHANT };
  }
  let result: TeamResult;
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
  const failure = teamFailure(result.status, result.code);
  if (failure.kind === "step_up") {
    redirect(stepUpUrl(TEAM_PATH));
  }
  if (result.status === HTTP_FORBIDDEN || result.status === HTTP_NOT_FOUND) {
    // What the page offered is out of date (a role changed, a member already removed):
    // show what is there now, so it does not go on offering what is refused.
    revalidatePath(TEAM_PATH);
  }
  return { error: failure.message };
}

/** Gives a member of the signed-in person's merchant another role. */
export async function changeMemberRole(
  shownMerchantId: string,
  userId: string,
  _previous: TeamActionState,
  formData: FormData,
): Promise<TeamActionState> {
  const fields = roleChangeSchema.safeParse({
    merchantId: shownMerchantId,
    userId,
    role: formField(formData, "role"),
  });
  if (!fields.success) {
    return { error: BAD_FORM };
  }
  const { merchantId, role } = fields.data;
  return changeTeam(merchantId, (current) => patchTeamRole(current, fields.data.userId, role));
}

/** Removes a member from the signed-in person's merchant. */
export async function removeMember(
  shownMerchantId: string,
  userId: string,
  _previous: TeamActionState,
): Promise<TeamActionState> {
  const fields = memberSchema.safeParse({ merchantId: shownMerchantId, userId });
  if (!fields.success) {
    return { error: BAD_FORM };
  }
  return changeTeam(fields.data.merchantId, (current) =>
    deleteTeamMember(current, fields.data.userId),
  );
}
