import table from "../../../components/ui/table.module.css";
import type { Payout } from "../../../lib/api/types";
import { formatDateTime, formatMoney } from "../../../lib/format";

const SHORT_ID_LENGTH = 8;

export function PayoutsTable({ payouts }: { payouts: readonly Payout[] }) {
  return (
    <div className={table.scroll}>
      <table className={table.table} aria-label="Payouts">
        <thead>
          <tr>
            <th>Payout</th>
            <th className={table.numeric}>Amount</th>
            <th className={table.numeric}>Made</th>
          </tr>
        </thead>
        <tbody>
          {payouts.map((payout) => (
            <tr key={payout.id}>
              <td className={`${table.nowrap} mono`}>{payout.id.slice(0, SHORT_ID_LENGTH)}</td>
              <td className={`${table.numeric} ${table.nowrap}`}>
                {formatMoney(payout.amount_minor, payout.currency)}
              </td>
              <td className={`${table.numeric} ${table.muted} ${table.nowrap}`}>
                <time dateTime={payout.created_at}>{formatDateTime(payout.created_at)}</time>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
