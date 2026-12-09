"use client";

import { type FormEvent, useId, useRef, useState, useTransition } from "react";
import { useAnnounce } from "../../../components/ui/Announcer";
import { Button } from "../../../components/ui/Button";
import form from "../../../components/ui/form.module.css";
import { acknowledgeReview } from "../../../lib/review-actions";
import { MAX_NOTE_LENGTH, noteProblem } from "../../../lib/review-rules";
import styles from "./reviews.module.css";
import { REVIEWS_TABLE_ID } from "./reviews-status";

const SHORT_PAYMENT_ID_LENGTH = 8;

type Props = {
  /** The merchant this page shows: the action refuses to act if the session has moved on. */
  merchantId: string;
  paymentId: string;
};

/**
 * The note that acknowledges one finding. The note lives in state and the request is built from
 * it: React 19 resets a form given an `action` after every run, a refused one too, and a person
 * whose note was refused should not have to type it again. The request is an async transition and
 * what follows is done from its answer, not from a render: the answer can reach the page together
 * with the refreshed tree, so that this form is gone before it would have seen the answer. A
 * success and a stale answer are said in a live region, which outlives the row, and the focus goes
 * to the table; a refusal that leaves the form in place is said once, by the form's own alert. The
 * button is busy, not off, while the request is out (an off button drops the keyboard focus).
 */
export function AcknowledgeForm({ merchantId, paymentId }: Props) {
  const id = useId();
  const short = paymentId.slice(0, SHORT_PAYMENT_ID_LENGTH);
  const announce = useAnnounce();
  const sending = useRef(false);
  const [pending, startTransition] = useTransition();
  const [note, setNote] = useState("");
  // The message is about the last request: it goes away once the person edits the note.
  const [error, setError] = useState<string | undefined>(undefined);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending.current) {
      return;
    }
    const problem = noteProblem(note);
    if (problem !== undefined) {
      setError(problem);
      return;
    }
    sending.current = true;
    const data = new FormData();
    data.set("note", note);
    startTransition(async () => {
      try {
        const result = await acknowledgeReview(merchantId, paymentId, data);
        if (result.done === true) {
          announce(`Finding for payment ${short} acknowledged.`);
        } else if (result.stale === true && result.error !== undefined) {
          announce(result.error);
        }
        if (result.done === true || result.stale === true) {
          // The form is going with the refresh: the table takes the focus.
          document.getElementById(REVIEWS_TABLE_ID)?.focus();
        }
        // An update after an await is a transition of its own.
        startTransition(() => setError(result.error));
      } finally {
        sending.current = false;
      }
    });
  };

  const errorId = `${id}-error`;
  return (
    <form className={styles.ack} onSubmit={submit} noValidate>
      <label className={form.label} htmlFor={`${id}-note`}>
        Note <span className="sr-only">for payment {short}</span>
      </label>
      <textarea
        id={`${id}-note`}
        className={styles.note}
        value={note}
        maxLength={MAX_NOTE_LENGTH}
        onChange={(event) => {
          setNote(event.target.value);
          setError(undefined);
        }}
        aria-invalid={error !== undefined}
        aria-describedby={error === undefined ? undefined : errorId}
      />
      <Button
        type="submit"
        variant="secondary"
        size="sm"
        // Busy, not disabled: a button that turns off drops the keyboard focus (the guard is above).
        aria-disabled={pending}
        aria-label={`${pending ? "Acknowledging" : "Acknowledge"} payment ${short}`}
      >
        {pending ? "Acknowledging…" : "Acknowledge"}
      </Button>
      {error !== undefined && (
        <p id={errorId} className={styles.error} role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
