"use client";

import { startTransition, useActionState, useEffect, useRef } from "react";
import { Button } from "../../../components/ui/Button";
import table from "../../../components/ui/table.module.css";
import type { PendingInvitation } from "../../../lib/api/types";
import { formatDateTime, label } from "../../../lib/format";
import { type InvitationActionState, revokeInvitation } from "../../../lib/invitation-actions";
import { shortId } from "../../../lib/team-rules";
import styles from "./team.module.css";
import { useAnnounce } from "./team-status";

type RowProps = {
  merchantId: string;
  invitation: PendingInvitation;
  /** Called once, when this invitation has been taken back: the row is about to go. */
  onRevoked: () => void;
};

/** One invitation, and the button that takes it back. */
function InvitationRow({ merchantId, invitation, onRevoked }: RowProps) {
  const handled = useRef<InvitationActionState | null>(null);
  const [state, action, pending] = useActionState<InvitationActionState, FormData>(
    (previous) => revokeInvitation(merchantId, invitation.id, previous),
    {},
  );

  useEffect(() => {
    if (state.done === true && handled.current !== state) {
      handled.current = state;
      onRevoked();
    }
  }, [state, onRevoked]);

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
      {/* Absolute and in UTC: the same words on the server and in the browser, whatever the minute. */}
      <td className={`${table.muted} ${table.nowrap}`}>
        <time dateTime={invitation.created_at}>{formatDateTime(invitation.created_at)}</time>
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
          onClick={pending ? undefined : revoke}
        >
          {pending ? "Revoking…" : "Revoke"}
          <span className="sr-only">
            {` invitation as ${label(invitation.role)}, open until ${formatDateTime(invitation.expires_at)}`}
          </span>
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

type Props = {
  merchantId: string;
  /** Undefined when they could not be read: the rest of the page still works. */
  invitations: readonly PendingInvitation[] | undefined;
};

/** The invitations that have not been answered, with the way to take each back. */
export function PendingInvitations({ merchantId, invitations }: Props) {
  const announce = useAnnounce();
  const listRef = useRef<HTMLDivElement>(null);
  // The row that made the change goes with it: say it, and keep the focus on something that stays.
  const revoked = useRef(() => {
    announce("Invitation revoked.");
    listRef.current?.focus();
  });
  revoked.current = () => {
    announce("Invitation revoked.");
    listRef.current?.focus();
  };
  const onRevoked = useRef(() => revoked.current()).current;

  if (invitations === undefined) {
    return (
      <p className={styles.empty}>The pending invitations could not be loaded. Reload the page.</p>
    );
  }
  return (
    <div ref={listRef} tabIndex={-1} className={table.scroll}>
      {invitations.length === 0 ? (
        <p className={styles.empty}>No pending invitations.</p>
      ) : (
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
              <InvitationRow
                key={invitation.id}
                merchantId={merchantId}
                invitation={invitation}
                onRevoked={onRevoked}
              />
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
