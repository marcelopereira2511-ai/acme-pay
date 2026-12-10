"use client";

import { Button } from "../../../components/ui/Button";
import { useAction } from "../../../components/ui/use-action";
import { markAllNotificationsRead, markNotificationRead } from "../../../lib/notification-actions";
import styles from "./notifications.module.css";
import { NOTIFICATIONS_TABLE_ID } from "./notifications-status";

type RowProps = {
  merchantId: string;
  id: string;
  /** What the person recognises it by, for the button's name. */
  summary: string;
};

/** Marks one notification read. The row stays: only its state changes. */
export function MarkReadButton({ merchantId, id, summary }: RowProps) {
  const { run, pending, error } = useAction();
  return (
    <div className={styles.cell}>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        aria-disabled={pending}
        aria-label={`Mark as read: ${summary}`}
        onClick={() =>
          run(() => markNotificationRead(merchantId, id), {
            said: "Marked as read.",
            focusWhenGone: [NOTIFICATIONS_TABLE_ID],
          })
        }
      >
        Mark as read
      </Button>
      {error !== undefined && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

type AllProps = {
  merchantId: string;
  /** How many are unread on this page: the button is for when there are some. */
  unread: number;
};

/** Marks everything the person was told of, for this merchant, read. */
export function MarkAllButton({ merchantId, unread }: AllProps) {
  const { run, pending, error } = useAction();
  return (
    <div className={styles.cell}>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        aria-disabled={pending || unread === 0}
        onClick={() =>
          unread === 0
            ? undefined
            : run(() => markAllNotificationsRead(merchantId), {
                said: "All notifications marked as read.",
                focusWhenGone: [NOTIFICATIONS_TABLE_ID],
              })
        }
      >
        Mark all as read
      </Button>
      {error !== undefined && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
