import Link from "next/link";
import { redirect } from "next/navigation";
import {
  AccountErasedError,
  getMe,
  SessionExpiredError,
  UnauthorizedError,
} from "../../../lib/api/client";
import { usePreviewFixtures } from "../../../lib/env";
import styles from "./login.module.css";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in — Acme Pay" };

type Props = {
  searchParams: Promise<{ erased?: string | string[] }>;
};

export default async function LoginPage({ searchParams }: Props) {
  // Set by the account deletion that has just ended the session. Only the exact
  // value shows the notice; anything else in the address is ignored.
  const erased = (await searchParams).erased === "1";

  // Already signed in: skip straight to the dashboard. In a preview build auth
  // is bypassed, so the screen stays reachable with its "enter" shortcut.
  let sessionEnded = false;
  if (!usePreviewFixtures) {
    try {
      await getMe();
      redirect("/payments");
    } catch (error) {
      // Signed in at the identity provider, but the account was erased and the
      // deletion of the sign-in did not finish: showing the form would loop.
      if (error instanceof AccountErasedError) {
        redirect("/account");
      }
      if (error instanceof SessionExpiredError) {
        // A genuine session that has lasted too long (ADR 0047): the form, and a word on why.
        sessionEnded = true;
      } else if (!(error instanceof UnauthorizedError)) {
        throw error;
      }
    }
  }

  return (
    <main className={styles.screen}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>Acme Pay</span>
          <span className={styles.testTag}>Test mode</span>
        </div>
        <h1 className={styles.heading}>Sign in</h1>
        <p className={styles.sub}>The payments dashboard. No real money, no card data.</p>
        {erased && (
          <p className={styles.notice} role="status">
            Your account was deleted.
          </p>
        )}
        {sessionEnded && (
          <p className={styles.notice} role="status">
            Your session ended after a long time. Sign in again.
          </p>
        )}
        <LoginForm preview={usePreviewFixtures} />
        {!usePreviewFixtures && (
          <p className={styles.footLink}>
            <Link href="/forgot-password">Forgot your password?</Link>
          </p>
        )}
      </div>
    </main>
  );
}
