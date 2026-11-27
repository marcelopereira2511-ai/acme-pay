import { CopyId } from "../../../../components/ui/CopyId";
import { Money } from "../../../../components/ui/Money";
import { StatusPill } from "../../../../components/ui/StatusPill";
import table from "../../../../components/ui/table.module.css";
import type { Refund } from "../../../../lib/api/types";
import { formatDateTime, label, refundTone } from "../../../../lib/format";

export function RefundsTable({ refunds }: { refunds: readonly Refund[] }) {
  return (
    <div className={table.scroll}>
      <table className={table.table} aria-label="Refunds">
        <thead>
          <tr>
            <th>Refund</th>
            <th>Status</th>
            <th>Reason</th>
            <th className={table.numeric}>Amount</th>
            <th className={table.numeric}>Requested</th>
          </tr>
        </thead>
        <tbody>
          {refunds.map((refund) => (
            <tr key={refund.id}>
              <td className={table.nowrap}>
                {refund.provider_refund_id !== null ? (
                  <CopyId value={refund.provider_refund_id} truncate={10} />
                ) : (
                  <span className={`mono ${table.muted}`}>{refund.id.slice(0, 8)}</span>
                )}
              </td>
              <td>
                <StatusPill status={refund.status} tone={refundTone(refund.status)} />
              </td>
              <td className={table.muted}>{refund.reason !== null ? label(refund.reason) : "—"}</td>
              <td className={table.numeric}>
                <Money amountMinor={refund.amount_minor} currency={refund.currency} />
              </td>
              <td className={`${table.numeric} ${table.muted} ${table.nowrap}`}>
                <time dateTime={refund.created_at}>{formatDateTime(refund.created_at)}</time>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
