"use client";

import Link from "next/link";
import { Button } from "../../../components/ui/Button";
import type { WebhookEndpoint } from "../../../lib/api/types";
import {
  removeEndpoint,
  rotateEndpointSecret,
  sendEndpointTest,
  setEndpointEnabled,
} from "../../../lib/webhook-endpoint-actions";
import { hostOf } from "../../../lib/webhook-endpoint-rules";
import { ConfirmAction } from "./confirm-action";
import styles from "./endpoints.module.css";
import { ADD_ENDPOINT_INPUT_ID, ENDPOINTS_TABLE_ID } from "./endpoints-status";
import { useRevealSecret } from "./secret-holder";
import { useEndpointAction } from "./use-endpoint-action";

type Props = {
  merchantId: string;
  endpoint: WebhookEndpoint;
};

/** What can be done to one endpoint. The API decides each time whether the person may. */
export function EndpointActions({ merchantId, endpoint }: Props) {
  const reveal = useRevealSecret();
  const host = hostOf(endpoint.url);
  const { run, pending, error } = useEndpointAction();

  return (
    <div className={styles.cell}>
      <div className={styles.actions}>
        <Button asChild variant="secondary" size="sm">
          <Link href={`/endpoints/${endpoint.id}`} aria-label={`History of ${host}`}>
            History
          </Link>
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-disabled={pending}
          aria-label={`Send test to ${host}`}
          onClick={() =>
            run(() => sendEndpointTest(merchantId, endpoint.id), {
              said: `Test delivery to ${host} queued. It appears in the history.`,
            })
          }
        >
          Send test
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-disabled={pending}
          aria-label={`${endpoint.enabled ? "Turn off" : "Turn on"} ${host}`}
          onClick={() =>
            run(() => setEndpointEnabled(merchantId, endpoint.id, !endpoint.enabled), {
              said: `${host} turned ${endpoint.enabled ? "off" : "on"}.`,
            })
          }
        >
          {endpoint.enabled ? "Turn off" : "Turn on"}
        </Button>
        <ConfirmAction
          label="Rotate secret"
          accessibleLabel={`Rotate secret of ${host}`}
          warning="The current secret stops working at once."
          confirmLabel="Rotate"
          confirmAccessibleLabel={`Rotate: confirm for ${host}`}
          pending={pending}
          onConfirm={() =>
            run(() => rotateEndpointSecret(merchantId, endpoint.id), {
              said: `Secret of ${host} rotated. The new one is shown above the list, once.`,
              onResult: (result) => {
                if (result.secret !== undefined) {
                  reveal({ ...result.secret, kind: "rotated", address: endpoint.url });
                }
              },
            })
          }
        />
        <ConfirmAction
          label="Remove"
          accessibleLabel={`Remove ${host}`}
          warning="Its history is removed with it."
          confirmLabel="Remove"
          confirmAccessibleLabel={`Remove: confirm for ${host}`}
          pending={pending}
          onConfirm={() =>
            run(() => removeEndpoint(merchantId, endpoint.id), {
              said: `${host} removed.`,
              focusWhenGone: [ENDPOINTS_TABLE_ID, ADD_ENDPOINT_INPUT_ID],
            })
          }
        />
      </div>
      {error !== undefined && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
