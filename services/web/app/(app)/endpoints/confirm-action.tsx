"use client";

import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/Button";
import styles from "./endpoints.module.css";

type Props = {
  /** What the button says before it asks: "Rotate secret". */
  label: string;
  /** The button's name for a screen reader, which begins with what it shows. */
  accessibleLabel: string;
  /** What will happen, said before the person confirms. */
  warning: string;
  confirmLabel: string;
  confirmAccessibleLabel: string;
  /** Busy: the request is out. The buttons stay (an off button drops the keyboard focus). */
  pending: boolean;
  onConfirm: () => void;
};

/**
 * A change that cannot be taken back asks once more, in the same place, without a dialog: the
 * button turns into a question with two answers, the focus goes to the confirming one, and Escape
 * or Cancel puts everything back, the focus on the first button again.
 */
export function ConfirmAction({
  label,
  accessibleLabel,
  warning,
  confirmLabel,
  confirmAccessibleLabel,
  pending,
  onConfirm,
}: Props) {
  const [asking, setAsking] = useState(false);
  // The buttons are reached through the element around them: the shared Button takes no ref.
  const first = useRef<HTMLSpanElement>(null);
  const confirm = useRef<HTMLSpanElement>(null);
  const wasAsking = useRef(false);

  useEffect(() => {
    if (asking) {
      confirm.current?.querySelector("button")?.focus();
    } else if (wasAsking.current) {
      first.current?.querySelector("button")?.focus();
    }
    wasAsking.current = asking;
  }, [asking]);

  const cancel = () => setAsking(false);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      cancel();
    }
  };

  if (!asking) {
    return (
      <span ref={first}>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-label={accessibleLabel}
          onClick={() => setAsking(true)}
        >
          {label}
        </Button>
      </span>
    );
  }
  return (
    <fieldset className={styles.confirm} onKeyDown={onKeyDown} aria-label={accessibleLabel}>
      <span className={styles.confirmText}>{warning}</span>
      <span ref={confirm}>
        <Button
          type="button"
          variant="danger"
          size="sm"
          aria-disabled={pending}
          aria-label={confirmAccessibleLabel}
          onClick={() => {
            onConfirm();
            cancel();
          }}
        >
          {confirmLabel}
        </Button>
      </span>
      <Button type="button" variant="ghost" size="sm" onClick={cancel}>
        Cancel
      </Button>
    </fieldset>
  );
}
