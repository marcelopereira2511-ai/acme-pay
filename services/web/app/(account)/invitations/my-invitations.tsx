"use client";

import Link from "next/link";
import { startTransition, useActionState } from "react";
import { Button } from "../../../components/ui/Button";
import type { MyInvitation } from "../../../lib/api/types";
import { formatDateTime, formatRelative, label } from "../../../lib/format";
import {
  acceptInvitation,
  declineInvitation,
  type InvitationActionState,
} from "../../../lib/invitation-actions";
import styles from "./invitations.module.css";

/** One invitation made for the signed-in person, with the two ways to answer it. */
function Invitation({ invitation }: { invitation: MyInvitation }) {
  const [accepted, accept, accepting] = useActionState<InvitationActionState, FormData>(
    (previous) => acceptInvitation(invitation.id, previous),
    {},
  );
  const [declined, decline, declining] = useActionState<InvitationActionState, FormData>(
    (previous) => declineInvitation(invitation.id, previous),
    {},
  );
  const busy = accepting || declining;
  const error = accepted.error ?? declined.error;
  const now = Date.now();

  return (
    <li className={styles.card}>
      <div>
        <h2 className={styles.merchant}>{invitation.merchant_name}</h2>
        <p className={styles.detail}>
          You are invited as <strong>{label(invitation.role)}</strong>. Sent{" "}
          <time dateTime={invitation.created_at} title={formatDateTime(invitation.created_at)}>
            {formatRelative(invitation.created_at, now)}
          </time>
          , open until{" "}
          <time dateTime={invitation.expires_at}>{formatDateTime(invitation.expires_at)}</time>.
        </p>
        {error !== undefined && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
      </div>
      <div className={styles.actions}>
        <Button
          type="button"
          variant="primary"
          size="md"
          aria-disabled={busy}
          aria-label={`Accept invitation to ${invitation.merchant_name}`}
          onClick={
            busy
              ? undefined
              : () => {
                  startTransition(() => {
                    accept(new FormData());
                  });
                }
          }
        >
          {accepting ? "Accepting…" : "Accept"}
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="md"
          aria-disabled={busy}
          aria-label={`Decline invitation to ${invitation.merchant_name}`}
          onClick={
            busy
              ? undefined
              : () => {
                  startTransition(() => {
                    decline(new FormData());
                  });
                }
          }
        >
          {declining ? "Declining…" : "Decline"}
        </Button>
      </div>
    </li>
  );
}

/** The invitations made for the signed-in person, or where to go on when there are none. */
export function MyInvitations({ invitations }: { invitations: readonly MyInvitation[] }) {
  if (invitations.length === 0) {
    return (
      <p className={styles.none}>
        You have no pending invitations. <Link href="/payments">Continue</Link>
      </p>
    );
  }
  return (
    <ul className={styles.list} aria-label="Invitations">
      {invitations.map((invitation) => (
        <Invitation key={invitation.id} invitation={invitation} />
      ))}
    </ul>
  );
}
