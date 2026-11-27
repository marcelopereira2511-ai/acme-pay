import type { PaymentEvent } from "../../../../lib/api/types";
import { formatDateTime, label, paymentTone } from "../../../../lib/format";
import styles from "./payment-timeline.module.css";

const SOURCE_LABEL: Record<string, string> = {
  api: "API",
  provider: "Provider check",
  webhook: "Webhook",
  reconciliation: "Reconciliation",
};

/** The payment's status history: the state machine, as it actually moved. */
export function PaymentTimeline({ events }: { events: readonly PaymentEvent[] }) {
  return (
    <ol className={styles.timeline}>
      {events.map((event) => (
        <li
          key={`${event.from_status ?? "start"}-${event.to_status}-${event.occurred_at}`}
          className={styles.step}
        >
          <span
            className={styles.dot}
            data-tone={paymentTone(event.to_status)}
            aria-hidden="true"
          />
          <div className={styles.body}>
            <div className={styles.line}>
              <span className={styles.status}>{label(event.to_status)}</span>
              <span className={styles.source}>{SOURCE_LABEL[event.source] ?? event.source}</span>
            </div>
            <time className={styles.time} dateTime={event.occurred_at}>
              {formatDateTime(event.occurred_at)}
            </time>
          </div>
        </li>
      ))}
    </ol>
  );
}
