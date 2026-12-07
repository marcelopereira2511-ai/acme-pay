import { redirect } from "next/navigation";
import { NewPasswordForm } from "../../../components/forms/NewPasswordForm";
import { usePreviewFixtures } from "../../../lib/env";
import { setNewPassword } from "../../../lib/password-actions";
import { passwordSession } from "../../../lib/password-session";
import { stepUpUrl } from "../../../lib/redirect";
import styles from "../login/login.module.css";

export const metadata = { title: "Choose a new password — Acme Pay" };

const THIS_PAGE = "/reset-password";
const INVALID_LINK = "/forgot-password?link=invalid";

/**
 * Where the e-mailed link leads. The link has already signed the person in; an
 * account with an authenticator app is first sent to enter a code, and comes back.
 * With no session at all (the page opened by hand, or the session ran out) the
 * way on is to ask for a new link.
 */
export default async function ResetPasswordPage() {
  if (!usePreviewFixtures) {
    const session = await passwordSession();
    if (session === "none") {
      redirect(INVALID_LINK);
    }
    if (session === "step_up") {
      redirect(stepUpUrl(THIS_PAGE));
    }
  }

  return (
    <main className={styles.screen}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>Acme Pay</span>
          <span className={styles.testTag}>Test mode</span>
        </div>
        <h1 className={styles.heading}>Choose a new password</h1>
        <p className={styles.sub}>You will be signed out of your other devices when you save it.</p>
        <NewPasswordForm
          action={setNewPassword}
          submitLabel="Save password"
          pendingLabel="Saving…"
        />
      </div>
    </main>
  );
}
