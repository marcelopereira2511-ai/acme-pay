import Link from "next/link";
import { StatusPill } from "../../../components/ui/StatusPill";
import table from "../../../components/ui/table.module.css";
import type { Dispute } from "../../../lib/api/types";
import { disputeTone, formatDateTime, formatMoney, label } from "../../../lib/format";

const SHORT_ID_LENGTH = 8;

export function DisputesTable({ disputes }: { disputes: readonly Dispute[] }) {
  return (
    <div className={table.scroll}>
      <table className={table.table} aria-label="Disputes">
        <thead>
          <tr>
            <th>Payment</th>
            <th className={table.numeric}>Amount</th>
            <th>Reason</th>
            <th>Status</th>
            <th className={table.numeric}>Answer by</th>
            <th className={table.numeric}>Opened</th>
          </tr>
        </thead>
        <tbody>
          {disputes.map((dispute) => (
            <tr key={dispute.id}>
              <td className={table.nowrap}>
                <Link
                  href={`/payments/${dispute.payment_id}`}
                  className={`${table.rowLink} mono`}
                  aria-label={`Payment ${dispute.payment_id.slice(0, SHORT_ID_LENGTH)}`}
                >
                  {dispute.payment_id.slice(0, SHORT_ID_LENGTH)}
                </Link>
              </td>
              <td className={`${table.numeric} ${table.nowrap}`}>
                {formatMoney(dispute.amount_minor, dispute.currency)}
              </td>
              <td>{label(dispute.reason)}</td>
              <td>
                <StatusPill status={dispute.status} tone={disputeTone(dispute.status)} />
              </td>
              <td className={`${table.numeric} ${table.muted} ${table.nowrap}`}>
                {dispute.evidence_due_by === null ? (
                  "—"
                ) : (
                  <time dateTime={dispute.evidence_due_by}>
                    {formatDateTime(dispute.evidence_due_by)}
                  </time>
                )}
              </td>
              <td className={`${table.numeric} ${table.muted} ${table.nowrap}`}>
                <time dateTime={dispute.created_at}>{formatDateTime(dispute.created_at)}</time>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
