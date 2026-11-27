import Link from "next/link";
import { CopyId } from "../../../components/ui/CopyId";
import { StatusPill } from "../../../components/ui/StatusPill";
import table from "../../../components/ui/table.module.css";
import type { InboxEvent } from "../../../lib/api/types";
import { formatDateTime, formatRelative, inboxTone, label } from "../../../lib/format";

/** Turns an event type into a short, readable label (the provider's dotted name). */
function eventTypeLabel(type: string): string {
  return type.replace(/^checkout\.session\./, "session.").replace(/_/g, " ");
}

export function InboxTable({ events }: { events: readonly InboxEvent[] }) {
  const now = Date.now();
  return (
    <div className={table.scroll}>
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
          </tr>
        </thead>
        <tbody>
          {events.map((event) => (
            <tr key={event.id}>
              <td className={table.nowrap}>
                <CopyId value={event.provider_event_id} truncate={10} />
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
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
