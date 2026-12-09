"use client";

import {
  type FormEvent,
  startTransition,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useAnnounce } from "../../../components/ui/Announcer";
import { Button } from "../../../components/ui/Button";
import form from "../../../components/ui/form.module.css";
import { acknowledgeReview, type ReviewActionState } from "../../../lib/review-actions";
import { MAX_NOTE_LENGTH } from "../../../lib/review-rules";
import styles from "./reviews.module.css";
import { REVIEWS_TABLE_ID } from "./reviews-status";

const NO_NOTE = "Write a note first: what you checked at the provider, and what you did.";
const SHORT_PAYMENT_ID_LENGTH = 8;

type Props = {
  /** The merchant this page shows: the action refuses to act if the session has moved on. */
  merchantId: string;
  paymentId: string;
};

/**
 * The note that acknowledges one finding. The note lives in state and the request is built from
 * it, as in the other forms: React 19 resets a form given an `action` after every run, a refused
 * one too, and a person whose note was refused should not have to type it again. The button is
 * busy, not off, while the request is out (an off button drops the keyboard focus), and a second
 * click does nothing. What happened is said in a live region, which outlives the row: once the
 * finding is acknowledged this form is gone with the refresh.
 */
export function AcknowledgeForm({ merchantId, paymentId }: Props) {
  const id = useId();
  const short = paymentId.slice(0, SHORT_PAYMENT_ID_LENGTH);
  const announce = useAnnounce();
  const handled = useRef<ReviewActionState | null>(null);
  const acknowledged = useRef(false);
  const [note, setNote] = useState("");
  const [empty, setEmpty] = useState(false);
  const [state, action, pending] = useActionState<ReviewActionState, FormData>(
    (previous, data) => acknowledgeReview(merchantId, paymentId, previous, data),
    {},
  );
  // The message is about the last request: it goes away once the person edits the note.
  const [editedAfter, setEditedAfter] = useState<ReviewActionState | null>(null);
  const error = empty ? NO_NOTE : editedAfter === state ? undefined : state.error;

  useEffect(() => {
    if (handled.current === state) {
      return;
    }
    if (state.done === true) {
      handled.current = state;
      acknowledged.current = true;
      announce(`Finding for payment ${short} acknowledged.`);
    } else if (state.error !== undefined) {
      handled.current = state;
      announce(state.error);
    }
  }, [state, announce, short]);

  // When the form goes, the focus would drop to the page: the table takes it instead.
  useEffect(
    () => () => {
      if (acknowledged.current) {
        document.getElementById(REVIEWS_TABLE_ID)?.focus();
      }
    },
    [],
  );

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) {
      return;
    }
    if (note.trim() === "") {
      setEmpty(true);
      return;
    }
    const data = new FormData();
    data.set("note", note);
    startTransition(() => {
      action(data);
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
          setEmpty(false);
          setEditedAfter(state);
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
