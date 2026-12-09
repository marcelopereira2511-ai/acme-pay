"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { Button } from "../../../../components/ui/Button";
import form from "../../../../components/ui/form.module.css";
import { createRecoveryCodes, type RecoveryCodesState } from "../../../../lib/recovery-actions";
import styles from "../account.module.css";

type Props = {
  remaining: number;
  /** When the current set was made, or null when there is none. */
  createdAt: string | null;
  /** Arrived straight from setting the authenticator app up. */
  welcome: boolean;
};

const COPIED_MS = 3000;

function plural(count: number): string {
  return `${count} recovery ${count === 1 ? "code" : "codes"}`;
}

function CopyCodes({ codes }: { codes: readonly string[] }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(codes.join("\n"));
      setCopied(true);
      setTimeout(() => setCopied(false), COPIED_MS);
    } catch {
      // The codes are on the screen; copying is a convenience.
    }
  }

  return (
    <div>
      <Button type="button" variant="secondary" size="md" onClick={copy}>
        Copy the codes
      </Button>
      <span role="status" className={styles.note}>
        {copied ? "Copied" : ""}
      </span>
    </div>
  );
}

/**
 * The person's recovery codes: how many are left, and a button that makes a new set and shows it
 * once. Nothing here can show an old set, because none is kept: only hashes are, on the server.
 */
export function RecoveryCodesPanel({ remaining, createdAt, welcome }: Props) {
  const [state, action, pending] = useActionState<RecoveryCodesState, FormData>(
    createRecoveryCodes,
    {},
  );

  if (state.codes !== undefined) {
    return (
      <div className={styles.copy}>
        <p>
          <strong>This is the only time these codes are shown.</strong> Keep them somewhere safe
          that is not on the phone with your authenticator app: each one works once, and having one
          is how you get back in if you lose the app.
        </p>
        <ol className={styles.codes}>
          {state.codes.map((code) => (
            <li key={code}>
              <code>{code}</code>
            </li>
          ))}
        </ol>
        <CopyCodes codes={state.codes} />
        <p>
          <Link href="/payments">I have saved them, go to the dashboard</Link>
        </p>
      </div>
    );
  }

  const hasCodes = remaining > 0;
  const since = createdAt === null ? undefined : new Date(createdAt).toISOString().slice(0, 10);

  return (
    <form className={form.form} action={action}>
      <div className={styles.copy}>
        {welcome && <p>Your authenticator app is set up. One more thing before you go on.</p>}
        <p>
          {hasCodes
            ? `You have ${plural(remaining)} left${since === undefined ? "" : `, made on ${since}`}.`
            : "You have no recovery codes."}{" "}
          If you lose the phone with your authenticator app, a recovery code and your password are
          the only way back into your account.
        </p>
        {hasCodes && <p>Making a new set replaces these: the old codes stop working.</p>}
      </div>
      {state.error !== undefined && (
        <p className={form.error} role="alert">
          {state.error}
        </p>
      )}
      <div>
        <Button type="submit" variant="primary" size="md" disabled={pending}>
          {pending ? "Creating…" : hasCodes ? "Replace my recovery codes" : "Create recovery codes"}
        </Button>
      </div>
      {welcome && (
        <p>
          <Link href="/payments">Skip for now</Link>
        </p>
      )}
    </form>
  );
}
