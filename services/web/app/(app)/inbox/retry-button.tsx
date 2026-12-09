"use client";

import { startTransition, useActionState, useEffect, useRef } from "react";
import { useAnnounce } from "../../../components/ui/Announcer";
import { Button } from "../../../components/ui/Button";
import { retryWebhook, type WebhookActionState } from "../../../lib/webhook-actions";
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
 * before it books anything, and each send-back is in the audit log. The button is off while the
 * request is out, so a double click is one request.
 */
export function RetryButton({ merchantId, eventId, providerEventId }: Props) {
  const short = shortEventId(providerEventId);
  const announce = useAnnounce();
  const handled = useRef<WebhookActionState | null>(null);
  const sentBack = useRef(false);
  const [state, action, pending] = useActionState<WebhookActionState>(
    (previous) => retryWebhook(merchantId, eventId, previous),
    {},
  );

  // Say what happened in the live region, which outlives the row: when the answer is that the page
  // was out of date (already sent back, deleted) the refresh takes this button away with the status
  // that offered it, and a message under it would go with it. The same goes for a success.
  useEffect(() => {
    if (handled.current === state) {
      return;
    }
    if (state.done === true) {
      handled.current = state;
      sentBack.current = true;
      announce(`Event ${short} sent back to the worker.`);
    } else if (state.error !== undefined) {
      handled.current = state;
      announce(state.error);
    }
  }, [state, announce, short]);

  // When the button goes, the focus would drop to the page: the table takes it instead.
  useEffect(
    () => () => {
      if (sentBack.current) {
        document.getElementById(INBOX_TABLE_ID)?.focus();
      }
    },
    [],
  );

  return (
    <div className={styles.retry}>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        // Busy, not disabled: a button that turns off drops the keyboard focus (the guard is below).
        aria-disabled={pending}
        aria-label={`${pending ? "Retrying" : "Retry"} event ${short}`}
        onClick={() => {
          if (pending) {
            return;
          }
          startTransition(() => {
            action();
          });
        }}
      >
        {pending ? "Retrying…" : "Retry"}
      </Button>
      {state.error !== undefined && (
        <p className={styles.retryError} role="alert">
          {state.error}
        </p>
      )}
    </div>
  );
}
