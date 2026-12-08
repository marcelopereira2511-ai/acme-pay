import table from "../../../components/ui/table.module.css";
import type { Role, TeamMember } from "../../../lib/api/types";
import { formatDateTime, label } from "../../../lib/format";
import { canManageTeam, shortId } from "../../../lib/team-rules";
import { MemberActions } from "./member-actions";
import styles from "./team.module.css";
import { TEAM_MEMBERS_ID } from "./team-status";

type Props = {
  /** The merchant the members belong to, which the actions check against the session. */
  merchantId: string;
  members: readonly TeamMember[];
  currentUserId: string;
  /** The role of the person looking at the page, and whether the merchant is the demo. */
  actorRole: Role;
  isDemo: boolean;
};

export function TeamTable({ merchantId, members, currentUserId, actorRole, isDemo }: Props) {
  const canManage = canManageTeam(actorRole, isDemo);
  return (
    // Focusable by script only: it is where the focus goes when the row that had it is gone.
    <div id={TEAM_MEMBERS_ID} tabIndex={-1} className={table.scroll}>
      <table className={table.table} aria-label="Team members">
        <thead>
          <tr>
            <th>User</th>
            <th>Role</th>
            <th className={table.numeric}>Joined</th>
            {canManage && <th className={table.numeric}>Manage</th>}
          </tr>
        </thead>
        <tbody>
          {members.map((member) => (
            <tr key={member.user_id}>
              <td className={table.nowrap}>
                <span className="mono">{shortId(member.user_id)}</span>
                {member.user_id === currentUserId && <span className={styles.you}>you</span>}
              </td>
              <td>
                <span className={styles.role}>{label(member.role)}</span>
              </td>
              <td className={`${table.numeric} ${table.muted} ${table.nowrap}`}>
                <time dateTime={member.created_at}>{formatDateTime(member.created_at)}</time>
              </td>
              {canManage && (
                <td className={table.numeric}>
                  <MemberActions
                    merchantId={merchantId}
                    userId={member.user_id}
                    memberRole={member.role}
                    actorRole={actorRole}
                    isSelf={member.user_id === currentUserId}
                    isDemo={isDemo}
                  />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
