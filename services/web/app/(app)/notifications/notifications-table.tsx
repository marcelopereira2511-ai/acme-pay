import Link from "next/link";
import { StatusPill } from "../../../components/ui/StatusPill";
import table from "../../../components/ui/table.module.css";
import type { Notification } from "../../../lib/api/types";
import { formatDateTime, formatRelative } from "../../../lib/format";
import { describeNotification } from "../../../lib/notification-rules";
import { MarkReadButton } from "./mark-read-buttons";
import styles from "./notifications.module.css";
import { NOTIFICATIONS_TABLE_ID } from "./notifications-status";

type Props = {
  notifications: readonly Notification[];
  merchantId: string;
};

export function NotificationsTable({ notifications, merchantId }: Props) {
  const now = Date.now();
  return (
    // Focusable by script only: after a change the row's button may have gone and the focus lands here.
    <div className={table.scroll} id={NOTIFICATIONS_TABLE_ID} tabIndex={-1}>
      <table className={table.table} aria-label="Notifications">
        <thead>
          <tr>
            <th>What happened</th>
            <th>State</th>
            <th className={table.numeric}>When</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {notifications.map((notification) => {
            const { text, href } = describeNotification(notification.kind, notification.ref);
            const unread = notification.read_at === null;
            return (
              <tr key={notification.id}>
                <td className={styles.what}>
                  {href === undefined ? (
                    <span>{text}</span>
                  ) : (
                    <Link href={href} className={table.rowLink}>
                      {text}
                    </Link>
                  )}
                </td>
                <td>
                  <StatusPill
                    status={unread ? "unread" : "read"}
                    tone={unread ? "info" : "neutral"}
                  />
                </td>
                <td className={`${table.numeric} ${table.muted} ${table.nowrap}`}>
                  <time
                    dateTime={notification.created_at}
                    title={formatDateTime(notification.created_at)}
                  >
                    {formatRelative(notification.created_at, now)}
                  </time>
                </td>
                <td>
                  {unread ? (
                    <MarkReadButton
                      merchantId={merchantId}
                      id={notification.id}
                      summary={`${text} (${formatRelative(notification.created_at, now)})`}
                    />
                  ) : (
                    <span className={table.muted}>—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
