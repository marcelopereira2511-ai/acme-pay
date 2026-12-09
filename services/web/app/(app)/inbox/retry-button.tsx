"use client";

import { useRef, useState, useTransition } from "react";
import { useAnnounce } from "../../../components/ui/Announcer";
import { Button } from "../../../components/ui/Button";
import { retryWebhook } from "../../../lib/webhook-actions";
import { shortEventId } from "../../../lib/webhook-rules";
import styles from "./inbox.module.css";
import { INBOX_TABLE_ID } from "./inbox-status";

type Props = {
  /** The merchant this page shows: the action refuses to act if the session has moved on. */
  merchantId: string;
  /** The inbox row's own id, which is what the API takes. */
  eventId: string;
  /** The provider's id, which is what the person recognises. */
  providerEventId: string;
};

/**
 * Sends one failed event back to the worker. There is no dialog: the worker still asks the provider
 * before it books anything, and each send-back is in the audit log. The request is an async
 * transition and what follows is done from its answer, not from a render: the answer can reach the
 * page together with the refreshed tree, so that this button is gone before it would have seen the
 * answer. A success and a stale answer are said in a live region, which outlives the row, and the
 * focus goes to the table; a refusal that leaves the button in place is said once, under it. The
 * button is busy, not off, while the request is out (an off button drops the keyboard focus), so a
 * double click is one request.
 */
export function RetryButton({ merchantId, eventId, providerEventId }: Props) {
  const short = shortEventId(providerEventId);
  const announce = useAnnounce();
  const sending = useRef(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | undefined>(undefined);

  const send = () => {
    if (sending.current) {
      return;
    }
    sending.current = true;
    startTransition(async () => {
      try {
        const result = await retryWebhook(merchantId, eventId);
        if (result.done === true) {
          announce(`Event ${short} sent back to the worker.`);
        } else if (result.stale === true && result.error !== undefined) {
          announce(result.error);
        }
        if (result.done === true || result.stale === true) {
          // The button is going with the refresh: the table takes the focus.
          document.getElementById(INBOX_TABLE_ID)?.focus();
        }
        // An update after an await is a transition of its own.
        startTransition(() => setError(result.error));
      } finally {
        sending.current = false;
      }
    });
  };

  return (
    <div className={styles.retry}>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        // Busy, not disabled: a button that turns off drops the keyboard focus (the guard is above).
        aria-disabled={pending}
        aria-label={`${pending ? "Retrying" : "Retry"} event ${short}`}
        onClick={send}
      >
        {pending ? "Retrying…" : "Retry"}
      </Button>
      {error !== undefined && (
        <p className={styles.retryError} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
