"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/Button";
import { type ResetRequestState, requestPasswordReset } from "../../../lib/password-actions";
import styles from "../login/login.module.css";
import { ProofOfWork } from "../login/proof-of-work";

/**
 * Asks for the e-mail address and sends the link. The same proof-of-work check as
 * signing in stands in front of it, and each challenge is good for one attempt, so
 * the widget is mounted again under a new key after every try.
 */
export function ForgotPasswordForm() {
  const [proofReady, setProofReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, action, pending] = useActionState(
    async (previous: ResetRequestState, formData: FormData): Promise<ResetRequestState> => {
      try {
        return await requestPasswordReset(previous, formData);
      } finally {
        setProofReady(false);
        setAttempt((count) => count + 1);
      }
    },
    {},
  );

  // The form that was focused is gone once the message takes its place: put the focus on
  // the message, which is also what makes a screen reader read it.
  const noticeRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (state.sent === true) {
      noticeRef.current?.focus();
    }
  }, [state.sent]);

  if (state.sent === true) {
    return (
      <>
        <p ref={noticeRef} tabIndex={-1} className={styles.notice} role="status">
          If that address has an account, we have sent a link to choose a new password. It works
          once and expires soon. Check your spam folder if it does not arrive.
        </p>
        <p className={styles.footLink}>
          <Link href="/login">Back to sign in</Link>
        </p>
      </>
    );
  }

  const hasError = state.error !== undefined;

  return (
    <form className={styles.form} action={action} noValidate>
      <div className={styles.field}>
        <label className={styles.label} htmlFor="email">
          Email
        </label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          className={styles.input}
          aria-invalid={hasError}
          aria-describedby={hasError ? "forgot-error" : undefined}
        />
      </div>
      <ProofOfWork key={attempt} onVerifiedChange={setProofReady} />
      {hasError && (
        <p id="forgot-error" className={styles.error} role="alert">
          {state.error}
        </p>
      )}
      <Button
        type="submit"
        variant="primary"
        size="md"
        disabled={pending || !proofReady}
        className={styles.submit}
      >
        {pending ? "Sending…" : "Send the link"}
      </Button>
    </form>
  );
}
