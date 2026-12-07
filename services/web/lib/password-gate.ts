import "server-only";

import { redirect } from "next/navigation";
import type { PasswordFlow } from "./password-flows";
import { passwordSession } from "./password-session";
import { stepUpUrl } from "./redirect";

/**
 * For the pages that show the new-password form: sends away whoever may not use it
 * yet, before anything is typed. A session that is gone starts over, and one that
 * has to show a code goes to the code screen and comes back. The action checks the
 * same again when the form is sent, because a code can age between the two.
 */
export async function guardPasswordPage(flow: PasswordFlow): Promise<void> {
  const session = await passwordSession({
    codeWithoutAuthenticator: flow.codeWithoutAuthenticator,
  });
  if (session === "none") {
    redirect(flow.noSession);
  }
  if (session === "step_up") {
    redirect(stepUpUrl(flow.page));
  }
}
