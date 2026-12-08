import Link from "next/link";
import { usePreviewFixtures } from "../../../lib/env";
import styles from "../login/login.module.css";
import { ForgotPasswordForm } from "./forgot-password-form";

export const metadata = { title: "Reset your password — Acme Pay" };

type Props = {
  searchParams: Promise<{ link?: string | string[] }>;
};

export default async function ForgotPasswordPage({ searchParams }: Props) {
  // Set by the e-mail link when it could not be used. Only the exact value shows the
  // notice; anything else in the address is ignored.
  const linkInvalid = (await searchParams).link === "invalid";

  return (
    <main className={styles.screen}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>Acme Pay</span>
          <span className={styles.testTag}>Test mode</span>
        </div>
        <h1 className={styles.heading}>Reset your password</h1>
        <p className={styles.sub}>
          Enter the email address of your account and we will send you a link to choose a new
          password.
        </p>
        {linkInvalid && (
          <p className={styles.error} role="alert">
            That link has expired or was already used. Ask for a new one below.
          </p>
        )}
        {usePreviewFixtures ? (
          <div className={styles.previewNote}>
            <p className={styles.hint}>Preview build: there is no e-mail to send.</p>
            <p className={styles.footLink}>
              <Link href="/login">Back to sign in</Link>
            </p>
          </div>
        ) : (
          <>
            <ForgotPasswordForm />
            <p className={styles.footLink}>
              <Link href="/login">Back to sign in</Link>
            </p>
          </>
        )}
      </div>
    </main>
  );
}
