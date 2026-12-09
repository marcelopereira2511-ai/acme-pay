import { StatusPill } from "../../../components/ui/StatusPill";
import table from "../../../components/ui/table.module.css";
import type { WebhookEndpoint } from "../../../lib/api/types";
import { formatDateTime, formatRelative } from "../../../lib/format";
import { EndpointActions } from "./endpoint-actions";
import styles from "./endpoints.module.css";
import { ENDPOINTS_TABLE_ID } from "./endpoints-status";

type Props = {
  endpoints: readonly WebhookEndpoint[];
  merchantId: string;
};

export function EndpointsTable({ endpoints, merchantId }: Props) {
  const now = Date.now();
  return (
    // Focusable by script only: after a removal the row's buttons are gone and the focus lands here.
    <div className={table.scroll} id={ENDPOINTS_TABLE_ID} tabIndex={-1}>
      <table className={table.table} aria-label="Webhook endpoints">
        <thead>
          <tr>
            <th>Address</th>
            <th>Status</th>
            <th className={table.numeric}>Secret</th>
            <th className={table.numeric}>Added</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {endpoints.map((endpoint) => (
            <tr key={endpoint.id}>
              <td>
                <code className={`mono ${styles.address}`}>{endpoint.url}</code>
              </td>
              <td>
                <StatusPill
                  status={endpoint.enabled ? "on" : "off"}
                  tone={endpoint.enabled ? "positive" : "neutral"}
                />
              </td>
              <td className={`${table.numeric} ${table.nowrap}`}>
                version {endpoint.secret_version}
              </td>
              <td className={`${table.numeric} ${table.muted} ${table.nowrap}`}>
                <time dateTime={endpoint.created_at} title={formatDateTime(endpoint.created_at)}>
                  {formatRelative(endpoint.created_at, now)}
                </time>
              </td>
              <td>
                <EndpointActions merchantId={merchantId} endpoint={endpoint} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
