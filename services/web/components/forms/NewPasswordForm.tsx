"use client";

import { useActionState, useId } from "react";
import type { PasswordState } from "../../lib/password-actions";
import { PASSWORD_MIN_LENGTH } from "../../lib/password-policy";
import { Button } from "../ui/Button";
import form from "../ui/form.module.css";

type Props = {
  /** The server action that sets the password; it redirects when it works. */
  action: (previous: PasswordState, formData: FormData) => Promise<PasswordState>;
  submitLabel: string;
  pendingLabel: string;
};

/**
 * The new password, typed twice. Uncontrolled on purpose: after a failed try React
 * clears the form, and a password is the one field that is better cleared than kept.
 */
export function NewPasswordForm({ action, submitLabel, pendingLabel }: Props) {
  const id = useId();
  const [state, formAction, pending] = useActionState<PasswordState, FormData>(action, {});
  const hasError = state.error !== undefined;
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  // The hint stays in the first field's description when an error is shown as well.
  const described = hasError ? `${errorId} ${hintId}` : hintId;

  return (
    <form className={form.form} action={formAction} noValidate>
      <div className={form.field}>
        <label className={form.label} htmlFor={`${id}-password`}>
          New password
        </label>
        <input
          id={`${id}-password`}
          name="password"
          type="password"
          autoComplete="new-password"
          className={form.input}
          required
          aria-invalid={hasError}
          aria-describedby={described}
        />
        <p id={hintId} className={form.hint}>
          Use at least {PASSWORD_MIN_LENGTH} characters.
        </p>
      </div>
      <div className={form.field}>
        <label className={form.label} htmlFor={`${id}-confirm`}>
          Type it again
        </label>
        <input
          id={`${id}-confirm`}
          name="confirm"
          type="password"
          autoComplete="new-password"
          className={form.input}
          required
          aria-invalid={hasError}
          aria-describedby={hasError ? errorId : undefined}
        />
      </div>
      {hasError && (
        <p id={errorId} className={form.error} role="alert">
          {state.error}
        </p>
      )}
      <Button type="submit" variant="primary" size="md" disabled={pending}>
        {pending ? pendingLabel : submitLabel}
      </Button>
    </form>
  );
}
