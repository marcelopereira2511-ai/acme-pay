import { NewPasswordForm } from "../../../components/forms/NewPasswordForm";
import { usePreviewFixtures } from "../../../lib/env";
import { setPasswordFromInvitation } from "../../../lib/password-actions";
import { INVITE_FLOW } from "../../../lib/password-flows";
import { guardPasswordPage } from "../../../lib/password-gate";
import styles from "../login/login.module.css";

export const metadata = { title: "Welcome — Acme Pay" };

/**
 * Where the link in an invitation e-mail leads. The link has already signed the person in, to
 * an account made for their address with no password yet: here they choose one, and go on to
 * the invitations waiting for them. With no session (the page opened by hand, the link used or
 * expired) the way on is to ask for a link to choose a password.
 */
export default async function WelcomePage() {
  if (!usePreviewFixtures) {
    await guardPasswordPage(INVITE_FLOW);
  }

  return (
    <main className={styles.screen}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>Acme Pay</span>
          <span className={styles.testTag}>Test mode</span>
        </div>
        <h1 className={styles.heading}>Welcome — choose a password</h1>
        <p className={styles.sub}>
          You were invited to a merchant. Choose a password for your account; you will then see the
          invitation and can accept it.
        </p>
        <NewPasswordForm
          action={setPasswordFromInvitation}
          submitLabel="Save password"
          pendingLabel="Saving…"
        />
      </div>
    </main>
  );
}
