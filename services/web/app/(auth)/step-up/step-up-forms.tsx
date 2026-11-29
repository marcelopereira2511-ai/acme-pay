"use client";

import { useActionState, useId } from "react";
import { Button } from "../../../components/ui/Button";
import form from "../../../components/ui/form.module.css";
import {
  type CodeState,
  type EnrolmentState,
  startEnrolment,
  verifyCode,
} from "../../../lib/step-up-actions";
import styles from "../login/login.module.css";
import local from "./step-up.module.css";

const CODE_LENGTH = 6;
const QR_SIZE_PX = 168;

type CodeFormProps = {
  factorId: string;
  next: string;
  /**
   * Put the cursor in the field when it appears. Right when it is the only thing
   * on the screen; wrong when a QR code and a key come first, because a person
   * using a screen reader would be taken past them.
   */
  autoFocus: boolean;
};

/** The six-digit code from the authenticator app, for a factor that is already confirmed. */
export function CodeForm({ factorId, next, autoFocus }: CodeFormProps) {
  const id = useId();
  const [state, action, pending] = useActionState<CodeState, FormData>(verifyCode, {});
  const hasError = state.error !== undefined;
  const errorId = `${id}-error`;

  return (
    <form className={form.form} action={action} noValidate>
      <input type="hidden" name="factorId" value={factorId} />
      <input type="hidden" name="next" value={next} />
      <div className={form.field}>
        <label className={form.label} htmlFor={`${id}-code`}>
          6-digit code
        </label>
        <input
          id={`${id}-code`}
          name="code"
          className={`${form.input} ${local.code}`}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          maxLength={CODE_LENGTH}
          required
          // biome-ignore lint/a11y/noAutofocus: the caller decides, and only when this is the one thing to do.
          autoFocus={autoFocus}
          aria-invalid={hasError}
          aria-describedby={hasError ? errorId : undefined}
        />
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
        {pending ? "Checking…" : "Confirm"}
      </Button>
    </form>
  );
}

/**
 * For an account with no authenticator app yet: start adding one, show the QR
 * code and the secret once, then ask for the first code to confirm it works.
 */
export function Enrolment({ next }: { next: string }) {
  const [state, action, pending] = useActionState<EnrolmentState, FormData>(startEnrolment, {});

  if (state.factorId !== undefined && state.qrCode !== undefined) {
    return (
      <div className={local.enrol}>
        <ol className={local.steps}>
          <li>Open an authenticator app and scan this code.</li>
          <li>Enter the 6-digit code the app shows.</li>
        </ol>
        {/* A data: image from Supabase, checked on the server to be an SVG. */}
        {/* biome-ignore lint/performance/noImgElement: a one-off inline image, nothing to optimise. */}
        <img
          className={local.qr}
          src={state.qrCode}
          width={QR_SIZE_PX}
          height={QR_SIZE_PX}
          alt="QR code that adds Acme Pay to an authenticator app"
        />
        {state.secret !== undefined && (
          <p className={form.hint}>
            Cannot scan it? Enter this key instead:{" "}
            <code className={local.secret}>{state.secret}</code>
          </p>
        )}
        <CodeForm factorId={state.factorId} next={next} autoFocus={false} />
      </div>
    );
  }

  return (
    <form className={form.form} action={action}>
      {state.error !== undefined && (
        <p className={form.error} role="alert">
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
        {pending ? "Starting…" : "Set up two-factor authentication"}
      </Button>
    </form>
  );
}
