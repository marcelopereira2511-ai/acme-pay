import { StatusPill } from "../../../../components/ui/StatusPill";
import table from "../../../../components/ui/table.module.css";
import type { WebhookDelivery } from "../../../../lib/api/types";
import { formatDateTime, formatRelative } from "../../../../lib/format";
import { deliveryTone, failureText } from "../../../../lib/webhook-endpoint-rules";
import styles from "../endpoints.module.css";
import { ResendButton } from "./resend-button";

type Props = {
  deliveries: readonly WebhookDelivery[];
  merchantId: string;
  endpointId: string;
};

const SHORT_ID_LENGTH = 8;

function When({ iso, now }: { iso: string; now: number }) {
  return (
    <time dateTime={iso} title={formatDateTime(iso)}>
      {formatRelative(iso, now)}
    </time>
  );
}

/** What came of each delivery: the receiver's status and one word for a failure, never what it said. */
export function DeliveriesTable({ deliveries, merchantId, endpointId }: Props) {
  const now = Date.now();
  return (
    <div className={table.scroll}>
      <table className={table.table} aria-label="Deliveries of this endpoint">
        <thead>
          <tr>
            <th>Event</th>
            <th>Status</th>
            <th className={table.numeric}>Attempts</th>
            <th className={table.numeric}>Receiver's status</th>
            <th>Result</th>
            <th className={table.numeric}>Made</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {deliveries.map((delivery) => (
            <tr key={delivery.id}>
              <td>
                <span className="mono">{delivery.event_type}</span>
                {delivery.resent_from !== null && (
                  <span className={styles.resendNote}>
                    resend of {delivery.resent_from.slice(0, SHORT_ID_LENGTH)}
                  </span>
                )}
              </td>
              <td>
                <StatusPill status={delivery.status} tone={deliveryTone(delivery.status)} />
              </td>
              <td className={table.numeric}>{delivery.attempts}</td>
              <td className={table.numeric}>
                {delivery.last_status === null ? "—" : delivery.last_status}
              </td>
              <td>
                {delivery.status === "delivered"
                  ? "Accepted"
                  : delivery.status === "pending" && delivery.last_failure === null
                    ? "Waiting"
                    : failureText(delivery.last_failure)}
              </td>
              <td className={`${table.numeric} ${table.muted} ${table.nowrap}`}>
                <When iso={delivery.created_at} now={now} />
              </td>
              <td>
                {delivery.status === "pending" ? (
                  <span className={table.muted}>—</span>
                ) : (
                  <ResendButton
                    merchantId={merchantId}
                    endpointId={endpointId}
                    deliveryId={delivery.id}
                    eventType={delivery.event_type}
                  />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
