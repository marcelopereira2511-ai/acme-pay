"use client";

import { useRef, useState, useTransition } from "react";
import { useAnnounce } from "../../../components/ui/Announcer";
import type { EndpointActionState } from "../../../lib/webhook-endpoint-actions";

interface RunOptions {
  /** What is said, politely, when the change was made. */
  readonly said: string;
  /** The element that takes the focus when the thing that was clicked is gone after the refresh. */
  readonly focusWhenGone?: string;
  /** Called with the answer once it is known, for a secret to be shown. */
  readonly onResult?: (result: EndpointActionState) => void;
}

/**
 * One change at a time for a row or a button. The request is an async transition and what follows is
 * done from its answer, not from a render: the answer can reach the page together with the
 * refreshed tree, so that what was clicked is gone before it would have seen the answer. A success
 * and a stale answer are said in a live region, which outlives the row; a refusal that leaves the
 * row in place is said once, under it. The buttons are busy, not off, while the request is out (an
 * off button drops the keyboard focus), and a ref makes a double click one request.
 */
export function useEndpointAction() {
  const announce = useAnnounce();
  const sending = useRef(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | undefined>(undefined);

  const run = (action: () => Promise<EndpointActionState>, options: RunOptions) => {
    if (sending.current) {
      return;
    }
    sending.current = true;
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await action();
        if (result.done === true) {
          announce(options.said);
        } else if (result.stale === true && result.error !== undefined) {
          announce(result.error);
        }
        options.onResult?.(result);
        if (
          options.focusWhenGone !== undefined &&
          (result.done === true || result.stale === true)
        ) {
          document.getElementById(options.focusWhenGone)?.focus();
        }
        // An update after an await is a transition of its own.
        startTransition(() => setError(result.error));
      } finally {
        sending.current = false;
      }
    });
  };

  return { run, pending, error };
}
