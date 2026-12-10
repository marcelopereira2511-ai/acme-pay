"use client";

import { type FormEvent, useEffect, useId, useRef, useState, useTransition } from "react";
import type { ReportAnswer, SupportAnswer } from "../../lib/api/types";
import { askReports, askSupport } from "../../lib/ask-actions";
import { MAX_QUESTION_LENGTH, questionProblem } from "../../lib/ask-rules";
import { useAnnounce } from "../ui/Announcer";
import { Button } from "../ui/Button";
import form from "../ui/form.module.css";
import { ReportAnswerView, SupportAnswerView } from "./AnswerViews";
import styles from "./ask.module.css";

type Props = {
  /** The merchant this page shows: the action refuses to act if the session has moved on. */
  merchantId: string;
  kind: "support" | "reports";
  /** What the field is called, and what the button says. */
  label: string;
  placeholder: string;
};

type Shown = { readonly support: SupportAnswer } | { readonly report: ReportAnswer };

/**
 * Asks an assistant. The question lives in state and the request is built from it, so a refused
 * question is not lost; the request is an async transition and what follows is done from its answer.
 * The answer is shown as text, in a region that takes the focus and is announced; the button is busy,
 * not off, while the model thinks (an off button drops the keyboard focus), and a ref makes a double
 * click one question.
 */
export function AskBox({ merchantId, kind, label, placeholder }: Props) {
  const id = useId();
  const announce = useAnnounce();
  const sending = useRef(false);
  const region = useRef<HTMLElement>(null);
  const [pending, startTransition] = useTransition();
  const [question, setQuestion] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [shown, setShown] = useState<Shown | undefined>(undefined);

  // A new answer takes the focus, once it is on the page.
  useEffect(() => {
    if (shown !== undefined) {
      region.current?.focus();
    }
  }, [shown]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending.current) {
      return;
    }
    const problem = questionProblem(question);
    if (problem !== undefined) {
      setError(problem);
      return;
    }
    sending.current = true;
    setError(undefined);
    const data = new FormData();
    data.set("question", question);
    startTransition(async () => {
      try {
        const state =
          kind === "support"
            ? await askSupport(merchantId, data)
            : await askReports(merchantId, data);
        startTransition(() => {
          if ("answer" in state && state.answer !== undefined) {
            setShown(
              kind === "support"
                ? { support: state.answer as SupportAnswer }
                : { report: state.answer as ReportAnswer },
            );
            setError(undefined);
          } else {
            // The old answer is of an older question: it does not stay under a refusal.
            setShown(undefined);
            setError(state.error);
          }
        });
        announce(state.error ?? "The answer is below.");
      } finally {
        sending.current = false;
      }
    });
  };

  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  return (
    <>
      <form className={styles.form} onSubmit={submit} noValidate>
        <label className={form.label} htmlFor={`${id}-question`}>
          {label}
        </label>
        <textarea
          id={`${id}-question`}
          className={styles.question}
          value={question}
          maxLength={MAX_QUESTION_LENGTH}
          placeholder={placeholder}
          onKeyDown={(event) => {
            // Enter asks (a question is one line); Shift+Enter is not a line break either.
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          onChange={(event) => {
            setQuestion(event.target.value);
            setError(undefined);
          }}
          aria-invalid={error !== undefined}
          aria-describedby={error === undefined ? hintId : `${hintId} ${errorId}`}
        />
        <div className={styles.row}>
          <Button type="submit" variant="primary" aria-disabled={pending}>
            {pending ? "Asking…" : "Ask"}
          </Button>
          <p id={hintId} className={styles.hint}>
            Up to {MAX_QUESTION_LENGTH} characters. Do not put personal details in a question.
          </p>
        </div>
        {error !== undefined && (
          <p id={errorId} className={styles.error} role="alert">
            {error}
          </p>
        )}
      </form>
      {shown !== undefined && (
        <section
          ref={region}
          className={styles.answer}
          tabIndex={-1}
          aria-labelledby={`${id}-answer`}
        >
          <h2 id={`${id}-answer`} className={styles.answerTitle}>
            Answer
          </h2>
          {"support" in shown ? (
            <SupportAnswerView answer={shown.support} />
          ) : (
            <ReportAnswerView answer={shown.report} />
          )}
        </section>
      )}
    </>
  );
}
