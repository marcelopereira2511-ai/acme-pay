"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./CopyId.module.css";
import { CheckIcon, CopyIcon } from "./icons";

type Props = {
  value: string;
  /** Show only the last N characters plus an ellipsis, full value on hover. */
  truncate?: number;
};

const RESET_MS = 1200;

/**
 * A monospace id with a copy button. Provider ids and trace ids are long and
 * often copied into the provider's own dashboard, so copying is first-class.
 */
export function CopyId({ value, truncate }: Props) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isTruncated = truncate !== undefined && value.length > truncate;
  const shown = isTruncated ? `…${value.slice(-truncate)}` : value;
  // The name begins with what is shown (WCAG 2.5.3, label in name), so someone who
  // says what they see reaches the button; a shortened id adds the whole one.
  const name = isTruncated ? `${shown}, copy the full id ${value}` : `${value}, copy`;

  useEffect(() => () => clearTimeout(timer.current), []);

  const handleCopy = async () => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
    timer.current = setTimeout(() => setState("idle"), RESET_MS);
  };

  return (
    <button
      type="button"
      className={styles.copy}
      onClick={handleCopy}
      title={`Copy ${value}`}
      aria-label={name}
    >
      <span className="mono">{shown}</span>
      <span className={styles.icon}>
        {state === "copied" ? (
          <CheckIcon width={13} height={13} />
        ) : (
          <CopyIcon width={13} height={13} />
        )}
      </span>
      <span className="sr-only" role="status">
        {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : ""}
      </span>
    </button>
  );
}
