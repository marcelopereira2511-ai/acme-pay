"use client";

import { ROLES, type Role } from "../../../lib/api/types";
import { assignableRoles, canManageMember } from "../../../lib/team-rules";
import { RemoveMemberDialog } from "./remove-member-dialog";
import { RoleForm } from "./role-form";
import styles from "./team.module.css";

type Props = {
  /** The merchant this page shows: the actions refuse to act if the session has moved on. */
  merchantId: string;
  userId: string;
  memberRole: Role;
  /** The role of the person looking at the page. */
  actorRole: Role;
  isSelf: boolean;
  isDemo: boolean;
};

/**
 * What the page offers for one member, which is only what the API would allow: it still
 * decides, and so does the database.
 */
export function MemberActions({
  merchantId,
  userId,
  memberRole,
  actorRole,
  isSelf,
  isDemo,
}: Props) {
  if (!canManageMember({ actorRole, memberRole, isSelf, isDemo })) {
    return null;
  }
  return (
    <div className={styles.actions}>
      <RoleForm
        key={memberRole}
        merchantId={merchantId}
        userId={userId}
        current={memberRole}
        options={assignableRoles(actorRole, ROLES)}
      />
      <RemoveMemberDialog merchantId={merchantId} userId={userId} />
    </div>
  );
}
