"use client";

import { Button } from "../../../../components/ui/Button";
import { resendDelivery } from "../../../../lib/webhook-endpoint-actions";
import styles from "../endpoints.module.css";
import { useEndpointAction } from "../use-endpoint-action";

type Props = {
  merchantId: string;
  endpointId: string;
  deliveryId: string;
  /** What the person recognises it by. */
  eventType: string;
};

/** Queues a copy of a delivery to be sent again, under a new id that points at this one. */
export function ResendButton({ merchantId, endpointId, deliveryId, eventType }: Props) {
  const { run, pending, error } = useEndpointAction();
  const short = deliveryId.slice(0, 8);
  return (
    <div className={styles.cell}>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        aria-disabled={pending}
        aria-label={`${pending ? "Resending" : "Resend"} ${eventType} delivery ${short}`}
        onClick={() =>
          run(() => resendDelivery(merchantId, endpointId, deliveryId), {
            said: `Delivery ${short} queued to be sent again. It appears at the top of the history.`,
          })
        }
      >
        {pending ? "Resending…" : "Resend"}
      </Button>
      {error !== undefined && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
