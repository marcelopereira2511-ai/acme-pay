"use client";

import { type FormEvent, useId, useRef, useState, useTransition } from "react";
import { useAnnounce } from "../../../components/ui/Announcer";
import { Button } from "../../../components/ui/Button";
import form from "../../../components/ui/form.module.css";
import { addEndpoint } from "../../../lib/webhook-endpoint-actions";
import { addressProblem, MAX_ENDPOINTS } from "../../../lib/webhook-endpoint-rules";
import styles from "./endpoints.module.css";
import { ADD_ENDPOINT_INPUT_ID } from "./endpoints-status";
import { useRevealSecret } from "./secret-holder";

type Props = {
  /** The merchant this page shows: the action refuses to act if the session has moved on. */
  merchantId: string;
  /** How many endpoints there are now: at the limit the form says so and does not ask. */
  count: number;
};

/**
 * Registers an address. The address lives in state and the request is built from it: React 19
 * resets a form given an `action` after every run, a refused one too, and a person whose address
 * was refused should not have to type it again. The request is an async transition and what follows
 * is done from its answer: on success the secret goes up to the panel, which shows it once. The
 * button is busy, not off, while the request is out (an off button drops the keyboard focus).
 */
export function AddEndpointForm({ merchantId, count }: Props) {
  const id = useId();
  const reveal = useRevealSecret();
  const announce = useAnnounce();
  const sending = useRef(false);
  const [pending, startTransition] = useTransition();
  const [url, setUrl] = useState("");
  // The message is about the last request: it goes away once the person edits the address.
  const [error, setError] = useState<string | undefined>(undefined);
  const full = count >= MAX_ENDPOINTS;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending.current || full) {
      return;
    }
    const problem = addressProblem(url);
    if (problem !== undefined) {
      setError(problem);
      return;
    }
    sending.current = true;
    const data = new FormData();
    data.set("url", url);
    startTransition(async () => {
      try {
        const result = await addEndpoint(merchantId, data);
        if (result.secret !== undefined) {
          announce("Endpoint added. Its signing secret is shown above the list, once.");
          reveal({ ...result.secret, kind: "created", address: url.trim() });
          startTransition(() => setUrl(""));
        } else if (result.stale === true && result.error !== undefined) {
          announce(result.error);
        }
        startTransition(() => setError(result.error));
      } finally {
        sending.current = false;
      }
    });
  };

  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <form className={styles.add} onSubmit={submit} noValidate>
      <label className={form.label} htmlFor={ADD_ENDPOINT_INPUT_ID}>
        Address that receives the events
      </label>
      <div className={styles.addRow}>
        <input
          id={ADD_ENDPOINT_INPUT_ID}
          className={styles.input}
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://example.com/webhooks/acme-pay"
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
            setError(undefined);
          }}
          aria-invalid={error !== undefined}
          aria-describedby={error === undefined ? hintId : `${hintId} ${errorId}`}
        />
        <Button
          type="submit"
          variant="primary"
          size="md"
          // Busy or full, not disabled: a button that turns off drops the keyboard focus (the guard is above).
          aria-disabled={pending || full}
        >
          {pending ? "Adding…" : "Add endpoint"}
        </Button>
      </div>
      <p id={hintId} className={styles.hint}>
        {full
          ? `This merchant has ${MAX_ENDPOINTS} endpoints, the most there can be. Remove one to add another.`
          : `${count} of ${MAX_ENDPOINTS} endpoints. A public https address. Adding one asks for a recent code from your authenticator app.`}
      </p>
      {error !== undefined && (
        <p id={errorId} className={styles.error} role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
