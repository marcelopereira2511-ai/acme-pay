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

  // Say it was done, in the live region: the row's button is going away with the page's refresh
  // (the event is not failed any more), and a message in the row would go with it.
  useEffect(() => {
    if (state.done === true && handled.current !== state) {
      handled.current = state;
      sentBack.current = true;
      announce(`Event ${short} sent back to the worker.`);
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
        disabled={pending}
        aria-label={`${pending ? "Retrying" : "Retry"} event ${short}`}
        onClick={() =>
          startTransition(() => {
            action();
          })
        }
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
