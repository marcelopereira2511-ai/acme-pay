"use client";

import { startTransition, useActionState, useEffect, useRef } from "react";
import { Button } from "../../../components/ui/Button";
import table from "../../../components/ui/table.module.css";
import type { PendingInvitation } from "../../../lib/api/types";
import { formatDateTime, formatRelative, label } from "../../../lib/format";
import { type InvitationActionState, revokeInvitation } from "../../../lib/invitation-actions";
import { shortId } from "../../../lib/team-rules";
import styles from "./team.module.css";
import { useAnnounce } from "./team-status";

type RowProps = { merchantId: string; invitation: PendingInvitation };

/** One invitation, and the button that takes it back. */
function InvitationRow({ merchantId, invitation }: RowProps) {
  const announce = useAnnounce();
  const handled = useRef<InvitationActionState | null>(null);
  const [state, action, pending] = useActionState<InvitationActionState, FormData>(
    (previous) => revokeInvitation(merchantId, invitation.id, previous),
    {},
  );
  const now = Date.now();

  useEffect(() => {
    if (state.done === true && handled.current !== state) {
      handled.current = state;
      announce("Invitation revoked.");
    }
  }, [state, announce]);

  const revoke = () => {
    startTransition(() => {
      action(new FormData());
    });
  };

  return (
    <tr>
      <td>
        <span className={styles.role}>{label(invitation.role)}</span>
      </td>
      <td className={table.nowrap}>
        <span className="mono">{shortId(invitation.invited_by)}</span>
      </td>
      <td className={`${table.muted} ${table.nowrap}`}>
        <time dateTime={invitation.created_at} title={formatDateTime(invitation.created_at)}>
          {formatRelative(invitation.created_at, now)}
        </time>
      </td>
      <td className={`${table.muted} ${table.nowrap}`}>
        <time dateTime={invitation.expires_at}>{formatDateTime(invitation.expires_at)}</time>
      </td>
      <td className={table.numeric}>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-disabled={pending}
          aria-label={`Revoke invitation as ${label(invitation.role)} sent ${formatRelative(invitation.created_at, now)}`}
          onClick={pending ? undefined : revoke}
        >
          {pending ? "Revoking…" : "Revoke"}
        </Button>
        {state.error !== undefined && (
          <p className={styles.rowError} role="alert">
            {state.error}
          </p>
        )}
      </td>
    </tr>
  );
}

type Props = { merchantId: string; invitations: readonly PendingInvitation[] };

/** The invitations that have not been answered, with the way to take each back. */
export function PendingInvitations({ merchantId, invitations }: Props) {
  if (invitations.length === 0) {
    return <p className={styles.empty}>No pending invitations.</p>;
  }
  return (
    <div className={table.scroll}>
      <table className={table.table} aria-label="Pending invitations">
        <thead>
          <tr>
            <th>Role</th>
            <th>Invited by</th>
            <th>Sent</th>
            <th>Expires</th>
            <th className={table.numeric}>Manage</th>
          </tr>
        </thead>
        <tbody>
          {invitations.map((invitation) => (
            <InvitationRow key={invitation.id} merchantId={merchantId} invitation={invitation} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
