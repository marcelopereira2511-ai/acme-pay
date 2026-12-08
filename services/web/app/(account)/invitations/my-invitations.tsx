"use client";

import Link from "next/link";
import { startTransition, useActionState, useRef, useState } from "react";
import { Button } from "../../../components/ui/Button";
import type { MyInvitation } from "../../../lib/api/types";
import { formatDateTime, label } from "../../../lib/format";
import {
  acceptInvitation,
  declineInvitation,
  type InvitationActionState,
} from "../../../lib/invitation-actions";
import styles from "./invitations.module.css";

type Verb = "accept" | "decline";

/** One invitation made for the signed-in person, with the two ways to answer it. */
function Invitation({
  invitation,
  onDeclined,
}: {
  invitation: MyInvitation;
  onDeclined: (merchantName: string) => void;
}) {
  // One state for both answers, so the message shown is always about the last one asked.
  const [state, act, busy] = useActionState<InvitationActionState, FormData>(
    async (previous, data) => {
      const result =
        data.get("verb") === "decline"
          ? await declineInvitation(invitation.id, previous)
          : await acceptInvitation(invitation.id, previous);
      if (result.done === true) {
        onDeclined(invitation.merchant_name);
      }
      return result;
    },
    {},
  );

  const answer = (verb: Verb) => () => {
    const data = new FormData();
    data.set("verb", verb);
    startTransition(() => {
      act(data);
    });
  };
  const asked = useRef<Verb | null>(null);

  return (
    <li className={styles.card}>
      <div>
        <h2 className={styles.merchant}>{invitation.merchant_name}</h2>
        <p className={styles.detail}>
          You are invited as <strong>{label(invitation.role)}</strong>. Sent{" "}
          <time dateTime={invitation.created_at}>{formatDateTime(invitation.created_at)}</time>,
          open until{" "}
          <time dateTime={invitation.expires_at}>{formatDateTime(invitation.expires_at)}</time>.
        </p>
        {state.error !== undefined && (
          <p className={styles.error} role="alert">
            {state.error}
          </p>
        )}
      </div>
      <div className={styles.actions}>
        <Button
          type="button"
          variant="primary"
          size="md"
          aria-disabled={busy}
          onClick={
            busy
              ? undefined
              : () => {
                  asked.current = "accept";
                  answer("accept")();
                }
          }
        >
          {busy && asked.current === "accept" ? "Accepting…" : "Accept"}
          <span className="sr-only">{` invitation to ${invitation.merchant_name}`}</span>
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="md"
          aria-disabled={busy}
          onClick={
            busy
              ? undefined
              : () => {
                  asked.current = "decline";
                  answer("decline")();
                }
          }
        >
          {busy && asked.current === "decline" ? "Declining…" : "Decline"}
          <span className="sr-only">{` invitation to ${invitation.merchant_name}`}</span>
        </Button>
      </div>
    </li>
  );
}

/** The invitations made for the signed-in person, or where to go on when there are none. */
export function MyInvitations({ invitations }: { invitations: readonly MyInvitation[] }) {
  const [said, setSaid] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  // A declined invitation's card goes: say it, and keep the focus on something that stays.
  const declined = (merchantName: string) => {
    setSaid(`Invitation to ${merchantName} declined.`);
    listRef.current?.focus();
  };

  return (
    <div ref={listRef} tabIndex={-1}>
      <p role="status" className="sr-only">
        {said}
      </p>
      {invitations.length === 0 ? (
        <p className={styles.none}>
          You have no pending invitations. <Link href="/payments">Continue</Link>
        </p>
      ) : (
        <ul className={styles.list} aria-label="Invitations">
          {invitations.map((invitation) => (
            <Invitation key={invitation.id} invitation={invitation} onDeclined={declined} />
          ))}
        </ul>
      )}
    </div>
  );
}
