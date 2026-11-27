import Link from "next/link";
import { Money } from "../../../components/ui/Money";
import { StatusPill } from "../../../components/ui/StatusPill";
import table from "../../../components/ui/table.module.css";
import type { Payment } from "../../../lib/api/types";
import { formatDateTime, formatMoney, formatRelative, paymentTone } from "../../../lib/format";

export function PaymentsTable({ payments }: { payments: readonly Payment[] }) {
  const now = Date.now();
  return (
    <div className={table.scroll}>
      <table className={table.table} aria-label="Payments">
        <thead>
          <tr>
            <th>Payment</th>
            <th>Description</th>
            <th>Status</th>
            <th className={table.numeric}>Amount</th>
            <th className={table.numeric}>Created</th>
          </tr>
        </thead>
        <tbody>
          {payments.map((payment) => (
            <tr key={payment.id} className={table.linkRow}>
              <td className={table.nowrap}>
                <Link
                  href={`/payments/${payment.id}`}
                  className={`${table.rowLink} mono`}
                  aria-label={`Payment ${payment.id.slice(0, 8)}, ${formatMoney(payment.amount_minor, payment.currency)}`}
                >
                  {payment.id.slice(0, 8)}
                </Link>
              </td>
              <td>{payment.description}</td>
              <td>
                <StatusPill status={payment.status} tone={paymentTone(payment.status)} />
              </td>
              <td className={table.numeric}>
                <Money amountMinor={payment.amount_minor} currency={payment.currency} />
              </td>
              <td className={`${table.numeric} ${table.muted} ${table.nowrap}`}>
                <time dateTime={payment.created_at} title={formatDateTime(payment.created_at)}>
                  {formatRelative(payment.created_at, now)}
                </time>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
