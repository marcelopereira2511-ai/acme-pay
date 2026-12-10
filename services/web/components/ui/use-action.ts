"use client";

import { useRef, useState, useTransition } from "react";
import { useAnnounce } from "./Announcer";

/** What every change of the dashboard answers with: done, refused with a sentence, or stale. */
export interface ActionState {
  readonly error?: string;
  readonly done?: boolean;
  readonly stale?: boolean;
}

interface RunOptions<State extends ActionState> {
  /** What is said, politely, when the change was made. */
  readonly said: string;
  /** The elements that may take the focus when what was clicked is gone after the refresh: the first that exists. */
  readonly focusWhenGone?: readonly string[];
  /** Called with the answer once it is known, for a secret to be shown. */
  readonly onResult?: (result: State) => void;
}

/**
 * One change at a time for a row or a button (a hook for any of the dashboard's changes). The request is an async transition and what follows is
 * done from its answer, not from a render: the answer can reach the page together with the
 * refreshed tree, so that what was clicked is gone before it would have seen the answer. A success
 * and a stale answer are said in a live region, which outlives the row; a refusal that leaves the
 * row in place is said once, under it. The buttons are busy, not off, while the request is out (an
 * off button drops the keyboard focus), and a ref makes a double click one request.
 */
export function useAction() {
  const announce = useAnnounce();
  const sending = useRef(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | undefined>(undefined);

  const run = <State extends ActionState>(
    action: () => Promise<State>,
    options: RunOptions<State>,
  ) => {
    if (sending.current) {
      // Not silent: the person asked for something and should hear that it was not started.
      announce("Another change is being made. Wait for it to finish, then try again.");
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
          const target = options.focusWhenGone
            .map((id) => document.getElementById(id))
            .find((element) => element !== null);
          target?.focus();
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
