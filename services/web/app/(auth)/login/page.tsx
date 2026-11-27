import { redirect } from "next/navigation";
import { getMe, UnauthorizedError } from "../../../lib/api/client";
import { usePreviewFixtures } from "../../../lib/env";
import styles from "./login.module.css";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in — Acme Pay" };

export default async function LoginPage() {
  // Already signed in: skip straight to the dashboard. In a preview build auth
  // is bypassed, so the screen stays reachable with its "enter" shortcut.
  if (!usePreviewFixtures) {
    try {
      await getMe();
      redirect("/payments");
    } catch (error) {
      if (!(error instanceof UnauthorizedError)) {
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
        <LoginForm preview={usePreviewFixtures} />
      </div>
    </main>
  );
}
