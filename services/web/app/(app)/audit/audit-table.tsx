import { CopyId } from "../../../components/ui/CopyId";
import table from "../../../components/ui/table.module.css";
import type { AuditEntry } from "../../../lib/api/types";
import { actionLabel, describeDetail } from "../../../lib/audit";
import { formatDateTime, formatRelative } from "../../../lib/format";
import { shortId } from "../../../lib/team-rules";
import styles from "./audit.module.css";

export function AuditTable({ entries }: { entries: readonly AuditEntry[] }) {
  const now = Date.now();
  return (
    <div className={table.scroll}>
      <table className={table.table} aria-label="Audit log">
        <thead>
          <tr>
            <th>Action</th>
            <th>By</th>
            <th>Target</th>
            <th>Detail</th>
            <th>Request</th>
            <th className={table.numeric}>When</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.id}>
              <td className={table.nowrap}>{actionLabel(entry.action)}</td>
              <td className={table.nowrap}>
                <span className="mono">{shortId(entry.actor_user_id)}</span>
              </td>
              <td className={table.nowrap}>
                {entry.target !== null ? (
                  <CopyId value={entry.target} truncate={8} />
                ) : (
                  <span className={table.muted}>—</span>
                )}
              </td>
              <td className={styles.detail}>{describeDetail(entry.action, entry.detail) || "—"}</td>
              <td className={table.nowrap}>
                {entry.trace_id !== null ? (
                  <CopyId value={entry.trace_id} truncate={12} />
                ) : (
                  <span className={table.muted}>—</span>
                )}
              </td>
              <td className={`${table.numeric} ${table.muted} ${table.nowrap}`}>
                <time dateTime={entry.occurred_at} title={formatDateTime(entry.occurred_at)}>
                  {formatRelative(entry.occurred_at, now)}
                </time>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
