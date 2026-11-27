import { Money } from "../../../../components/ui/Money";
import table from "../../../../components/ui/table.module.css";
import type { LedgerEntry } from "../../../../lib/api/types";
import { label } from "../../../../lib/format";

interface Group {
  readonly transactionId: string;
  readonly kind: string;
  readonly entries: LedgerEntry[];
}

function groupByTransaction(entries: readonly LedgerEntry[]): Group[] {
  const order: string[] = [];
  const groups = new Map<string, Group>();
  for (const entry of entries) {
    let group = groups.get(entry.transaction_id);
    if (group === undefined) {
      group = { transactionId: entry.transaction_id, kind: entry.kind, entries: [] };
      groups.set(entry.transaction_id, group);
      order.push(entry.transaction_id);
    }
    group.entries.push(entry);
  }
  return order.map((id) => groups.get(id) as Group);
}

/**
 * The double-entry ledger for this payment. One transaction id is shared by the
 * debit and credit of a posting; the accounts carry their real names.
 */
export function LedgerTable({ entries }: { entries: readonly LedgerEntry[] }) {
  const groups = groupByTransaction(entries);
  return (
    <div className={table.scroll}>
      <table className={table.table} aria-label="Ledger entries">
        <thead>
          <tr>
            <th>Transaction</th>
            <th>Account</th>
            <th className={table.numeric}>Debit</th>
            <th className={table.numeric}>Credit</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((group) =>
            group.entries.map((entry, index) => (
              <tr key={`${group.transactionId}-${entry.account}-${entry.direction}`}>
                <td className={table.nowrap}>
                  {index === 0 ? (
                    <span className="mono" title={group.transactionId}>
                      {label(group.kind)} · {group.transactionId.slice(0, 8)}
                    </span>
                  ) : (
                    // Visually blank, but a screen reader still hears which
                    // transaction this line belongs to.
                    <span className="sr-only">
                      {label(group.kind)} {group.transactionId.slice(0, 8)}
                    </span>
                  )}
                </td>
                <td>{label(entry.account)}</td>
                <td className={table.numeric}>
                  {entry.direction === "debit" ? (
                    <Money amountMinor={entry.amount_minor} currency={entry.currency} />
                  ) : (
                    <span className={table.muted}>—</span>
                  )}
                </td>
                <td className={table.numeric}>
                  {entry.direction === "credit" ? (
                    <Money amountMinor={entry.amount_minor} currency={entry.currency} />
                  ) : (
                    <span className={table.muted}>—</span>
                  )}
                </td>
              </tr>
            )),
          )}
        </tbody>
      </table>
      <p
        className={table.muted}
        style={{
          padding: "var(--space-2) var(--space-3) 0",
          margin: 0,
          fontSize: "var(--text-sm)",
        }}
      >
        Debits equal credits in every transaction; the database enforces it.
      </p>
    </div>
  );
}
