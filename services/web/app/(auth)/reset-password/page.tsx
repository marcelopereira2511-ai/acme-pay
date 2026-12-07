import { NewPasswordForm } from "../../../components/forms/NewPasswordForm";
import { usePreviewFixtures } from "../../../lib/env";
import { setNewPassword } from "../../../lib/password-actions";
import { RESET_FLOW } from "../../../lib/password-flows";
import { guardPasswordPage } from "../../../lib/password-gate";
import styles from "../login/login.module.css";

export const metadata = { title: "Choose a new password — Acme Pay" };

/**
 * Where the e-mailed link leads. The link has already signed the person in; an
 * account with an authenticator app is first sent to enter a code, and comes back.
 * With no session at all (the page opened by hand, or the session ran out) the
 * way on is to ask for a new link.
 */
export default async function ResetPasswordPage() {
  if (!usePreviewFixtures) {
    await guardPasswordPage(RESET_FLOW);
  }

  return (
    <main className={styles.screen}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>Acme Pay</span>
          <span className={styles.testTag}>Test mode</span>
        </div>
        <h1 className={styles.heading}>Choose a new password</h1>
        <p className={styles.sub}>
          Your other sessions will be ended when you save it: they cannot be renewed, though one
          that is open right now may keep working until it expires.
        </p>
        <NewPasswordForm
          action={setNewPassword}
          submitLabel="Save password"
          pendingLabel="Saving…"
        />
      </div>
    </main>
  );
}
