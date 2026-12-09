import Link from "next/link";
import { CopyId } from "../../../components/ui/CopyId";
import { StatusPill } from "../../../components/ui/StatusPill";
import table from "../../../components/ui/table.module.css";
import type { InboxEvent, Role } from "../../../lib/api/types";
import { formatDateTime, formatRelative, inboxTone, label } from "../../../lib/format";
import { canRetryWebhook, isRetryable, SHORT_EVENT_ID_LENGTH } from "../../../lib/webhook-rules";
import { INBOX_TABLE_ID } from "./inbox-status";
import { RetryButton } from "./retry-button";

/** Turns an event type into a short, readable label (the provider's dotted name). */
function eventTypeLabel(type: string): string {
  return type.replace(/^checkout\.session\./, "session.").replace(/_/g, " ");
}

type Props = {
  events: readonly InboxEvent[];
  /** The merchant the page shows, and the role of the person looking at it. */
  merchantId: string;
  viewerRole: Role;
};

export function InboxTable({ events, merchantId, viewerRole }: Props) {
  const now = Date.now();
  const canRetry = canRetryWebhook(viewerRole);
  return (
    // Focusable by script only: after a send-back the row's button is gone and the focus lands here.
    <div className={table.scroll} id={INBOX_TABLE_ID} tabIndex={-1}>
      <table className={table.table} aria-label="Webhook events">
        <thead>
          <tr>
            <th>Event</th>
            <th>Type</th>
            <th>Status</th>
            <th>Outcome</th>
            <th className={table.numeric}>Attempts</th>
            <th className={table.numeric}>Duplicates</th>
            <th>Payment</th>
            <th className={table.numeric}>Received</th>
            {canRetry && <th>Actions</th>}
          </tr>
        </thead>
        <tbody>
          {events.map((event) => (
            <tr key={event.id}>
              <td className={table.nowrap}>
                <CopyId value={event.provider_event_id} truncate={SHORT_EVENT_ID_LENGTH} />
              </td>
              <td className={table.nowrap}>{eventTypeLabel(event.event_type)}</td>
              <td>
                <StatusPill status={event.status} tone={inboxTone(event.status)} />
              </td>
              <td className={table.muted}>{event.outcome !== null ? label(event.outcome) : "—"}</td>
              <td className={table.numeric}>{event.attempts}</td>
              <td className={table.numeric}>
                {event.duplicate_count > 0 ? (
                  event.duplicate_count
                ) : (
                  <span className={table.muted}>—</span>
                )}
              </td>
              <td className={table.nowrap}>
                {event.payment_id !== null ? (
                  <Link
                    href={`/payments/${event.payment_id}`}
                    className={`${table.rowLink} mono`}
                    aria-label={`Payment ${event.payment_id.slice(0, 8)}`}
                  >
                    {event.payment_id.slice(0, 8)}
                  </Link>
                ) : (
                  <span className={table.muted}>—</span>
                )}
              </td>
              <td className={`${table.numeric} ${table.muted} ${table.nowrap}`}>
                <time dateTime={event.received_at} title={formatDateTime(event.received_at)}>
                  {formatRelative(event.received_at, now)}
                </time>
              </td>
              {canRetry && (
                <td className={table.nowrap}>
                  {isRetryable(event.status) && (
                    <RetryButton
                      merchantId={merchantId}
                      eventId={event.id}
                      providerEventId={event.provider_event_id}
                    />
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
