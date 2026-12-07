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
const HTTP_NOT_FOUND = 404;

const roleChangeSchema = z.object({ userId: z.uuid(), role: z.enum(ROLES) });
const memberSchema = z.object({ userId: z.uuid() });

/**
 * Makes a change of the team as the signed-in person. The merchant comes from the
 * session, never from the form, and the API makes the real decisions (role, second
 * factor, who may touch an owner); this only asks and reports what it answered.
 * A missing or stale second factor is not an error to show: the person is sent to
 * enter a code and brought back to the team page.
 */
async function changeTeam(
  call: (merchantId: string) => Promise<TeamResult>,
): Promise<TeamActionState> {
  const { merchant } = await requireActive();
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
  if (result.status === HTTP_NOT_FOUND) {
    // The list is out of date (someone else removed them): show what is there now.
    revalidatePath(TEAM_PATH);
  }
  return { error: failure.message };
}

/** Gives a member of the signed-in person's merchant another role. */
export async function changeMemberRole(
  userId: string,
  _previous: TeamActionState,
  formData: FormData,
): Promise<TeamActionState> {
  const fields = roleChangeSchema.safeParse({ userId, role: formField(formData, "role") });
  if (!fields.success) {
    return { error: BAD_FORM };
  }
  const { role } = fields.data;
  return changeTeam((merchantId) => patchTeamRole(merchantId, fields.data.userId, role));
}

/** Removes a member from the signed-in person's merchant. */
export async function removeMember(
  userId: string,
  _previous: TeamActionState,
  _formData: FormData,
): Promise<TeamActionState> {
  const fields = memberSchema.safeParse({ userId });
  if (!fields.success) {
    return { error: BAD_FORM };
  }
  return changeTeam((merchantId) => deleteTeamMember(merchantId, fields.data.userId));
}
