"use client";

import { Button } from "../../../../components/ui/Button";
import { useAction } from "../../../../components/ui/use-action";
import { sendEndpointTest } from "../../../../lib/webhook-endpoint-actions";
import styles from "../endpoints.module.css";

type Props = {
  merchantId: string;
  endpointId: string;
  host: string;
};

/** Queues a test delivery to the endpoint of this page. */
export function TestSendButton({ merchantId, endpointId, host }: Props) {
  const { run, pending, error } = useAction();
  return (
    <div className={styles.cell}>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        aria-disabled={pending}
        aria-label={pending ? `Sending test to ${host}` : `Send test to ${host}`}
        onClick={() =>
          run(() => sendEndpointTest(merchantId, endpointId), {
            said: `Test delivery to ${host} queued. It appears at the top of the history.`,
          })
        }
      >
        {pending ? "Sending…" : "Send test"}
      </Button>
      {error !== undefined && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
