import Link from "next/link";
import { requireSession } from "../../../lib/api/session";
import { usePreviewFixtures } from "../../../lib/env";
import styles from "../login/login.module.css";
import { RecoverForm } from "./recover-form";

export const metadata = { title: "Lost your authenticator? — Acme Pay" };

export default async function RecoverAuthenticatorPage() {
  await requireSession();

  return (
    <main className={styles.screen}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>Acme Pay</span>
          <span className={styles.testTag}>Test mode</span>
        </div>
        <h1 className={styles.heading}>Lost your authenticator app?</h1>
        {usePreviewFixtures ? (
          <p className={styles.sub}>This is not available in the preview build.</p>
        ) : (
          <>
            <p className={styles.sub}>
              Enter your password and one of the recovery codes you were shown when you set the app
              up. The app is then removed from your account, and you set a new one up straight away.
              Each code works once, and using one makes the rest stop working.
            </p>
            <RecoverForm />
          </>
        )}
        <p className={styles.sub}>
          <Link href="/payments">Cancel</Link>
        </p>
      </div>
    </main>
  );
}
