import table from "../../../components/ui/table.module.css";
import type { TeamMember } from "../../../lib/api/types";
import { formatDateTime, label } from "../../../lib/format";
import styles from "./team.module.css";

type Props = {
  members: readonly TeamMember[];
  currentUserId: string;
};

export function TeamTable({ members, currentUserId }: Props) {
  return (
    <div className={table.scroll}>
      <table className={table.table} aria-label="Team members">
        <thead>
          <tr>
            <th>User</th>
            <th>Role</th>
            <th className={table.numeric}>Joined</th>
          </tr>
        </thead>
        <tbody>
          {members.map((member) => (
            <tr key={member.user_id}>
              <td className={table.nowrap}>
                <span className="mono">{member.user_id.slice(0, 8)}</span>
                {member.user_id === currentUserId && <span className={styles.you}>you</span>}
              </td>
              <td>
                <span className={styles.role}>{label(member.role)}</span>
              </td>
              <td className={`${table.numeric} ${table.muted} ${table.nowrap}`}>
                <time dateTime={member.created_at}>{formatDateTime(member.created_at)}</time>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
