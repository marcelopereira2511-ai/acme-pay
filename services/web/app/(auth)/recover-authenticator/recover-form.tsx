"use client";

import { useActionState, useId } from "react";
import { Button } from "../../../components/ui/Button";
import form from "../../../components/ui/form.module.css";
import { type RecoverState, recoverAuthenticator } from "../../../lib/recovery-actions";
import styles from "../login/login.module.css";

const MAX_CODE_LENGTH = 64;

/**
 * Password and one recovery code, which together have the authenticator app removed from the
 * account. The form is emptied after every run, so the code comes back from the action and the
 * password never does: a person who got the code wrong types the password again, and nothing the
 * server held is echoed into the page.
 */
export function RecoverForm() {
  const id = useId();
  const [state, action, pending] = useActionState<RecoverState, FormData>(recoverAuthenticator, {});
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const hasError = state.error !== undefined;
  const aboutPassword = hasError && state.field === "password";
  const aboutCode = hasError && state.field === "code";

  return (
    <form className={form.form} action={action} noValidate>
      <div className={form.field}>
        <label className={form.label} htmlFor={`${id}-password`}>
          Password
        </label>
        <input
          id={`${id}-password`}
          name="password"
          type="password"
          className={form.input}
          autoComplete="current-password"
          required
          aria-invalid={aboutPassword}
          aria-describedby={aboutPassword ? errorId : undefined}
        />
      </div>
      <div className={form.field}>
        <label className={form.label} htmlFor={`${id}-code`}>
          Recovery code
        </label>
        <input
          id={`${id}-code`}
          name="code"
          className={form.input}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={MAX_CODE_LENGTH}
          required
          // Remounted with what was typed, because the form is emptied after every run.
          key={state.code ?? ""}
          defaultValue={state.code ?? ""}
          aria-invalid={aboutCode}
          aria-describedby={aboutCode ? `${hintId} ${errorId}` : hintId}
        />
        <p id={hintId} className={form.hint}>
          Four groups of four, like ABCD-EFGH-JKLM-NPQR.
        </p>
      </div>
      {hasError && (
        <p id={errorId} className={form.error} role="alert">
          {state.error}
        </p>
      )}
      <Button
        type="submit"
        variant="primary"
        size="md"
        disabled={pending}
        className={styles.submit}
      >
        {pending ? "Removing…" : "Remove my authenticator"}
      </Button>
    </form>
  );
}
