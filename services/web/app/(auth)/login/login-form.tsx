"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { Button } from "../../../components/ui/Button";
import { type SignInState, signIn } from "../../../lib/actions";
import styles from "./login.module.css";
import { ProofOfWork } from "./proof-of-work";

export function LoginForm({ preview }: { preview: boolean }) {
  const [proofReady, setProofReady] = useState(false);
  // Each attempt spends its challenge, win or lose: the widget is mounted anew, under
  // a key that changes, and starts on a fresh one.
  const [attempt, setAttempt] = useState(0);
  const [state, action, pending] = useActionState(
    async (previous: SignInState, formData: FormData): Promise<SignInState> => {
      try {
        return await signIn(previous, formData);
      } finally {
        setProofReady(false);
        setAttempt((count) => count + 1);
      }
    },
    {},
  );

  if (preview) {
    return (
      <div className={styles.previewNote}>
        <p className={styles.hint}>
          Preview build: sign-in is bypassed and the dashboard shows sample data.
        </p>
        <Button asChild variant="primary" size="md" className={styles.submit}>
          <Link href="/payments">Enter dashboard</Link>
        </Button>
      </div>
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
          aria-describedby={hasError ? "login-error" : undefined}
        />
      </div>
      <div className={styles.field}>
        <label className={styles.label} htmlFor="password">
          Password
        </label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          className={styles.input}
          aria-invalid={hasError}
          aria-describedby={hasError ? "login-error" : undefined}
        />
      </div>
      <ProofOfWork key={attempt} onVerifiedChange={setProofReady} />
      {hasError && (
        <p id="login-error" className={styles.error} role="alert">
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
        {pending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
