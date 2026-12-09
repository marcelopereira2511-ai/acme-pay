"use client";

import {
  type FormEvent,
  startTransition,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "../../../components/ui/Button";
import form from "../../../components/ui/form.module.css";
import type { Role } from "../../../lib/api/types";
import { label } from "../../../lib/format";
import { type InvitationActionState, sendInvitation } from "../../../lib/invitation-actions";
import styles from "./team.module.css";
import { useAnnounce } from "./team-status";

const MAX_EMAIL_LENGTH = 254;

type Props = {
  merchantId: string;
  /** The roles the person looking may invite as, the least privileged last; the API decides again. */
  roles: readonly Role[];
};

/**
 * Invites an address in a role. The fields live in state and the request is built from them,
 * as in the role form: React 19 resets a form given an `action` after every run, a failed one
 * too, and a person whose invitation was refused should not have to type it again. The address
 * is cleared only once the invitation is sent. A second submit while one is under way is
 * ignored: each would ask the provider to send an e-mail and count against the day's limit.
 */
export function InviteForm({ merchantId, roles }: Props) {
  const id = useId();
  const announce = useAnnounce();
  const emailRef = useRef<HTMLInputElement>(null);
  const handled = useRef<InvitationActionState | null>(null);
  const [email, setEmail] = useState("");
  const [chosen, setChosen] = useState<string>("");
  // The role shown is the one chosen if it is still on offer, else the least privileged.
  const role = roles.find((option) => option === chosen) ?? roles.at(-1) ?? "";
  const [state, action, pending] = useActionState<InvitationActionState, FormData>(
    (previous, data) => sendInvitation(merchantId, previous, data),
    {},
  );
  // The message is about the last request: it goes away once the person edits the address.
  const [editedAfter, setEditedAfter] = useState<InvitationActionState | null>(null);
  const error = editedAfter === state ? undefined : state.error;

  useEffect(() => {
    if (state.done === true && handled.current !== state) {
      handled.current = state;
      setEmail("");
      announce("Invitation sent.");
      emailRef.current?.focus();
    }
  }, [state, announce]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) {
      return;
    }
    const data = new FormData();
    data.set("email", email);
    data.set("role", role);
    startTransition(() => {
      action(data);
    });
  };

  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const hasError = error !== undefined;
  const addressRefused = hasError && state.field === "email";
  return (
    <form className={styles.invite} onSubmit={submit} noValidate>
      <div className={styles.inviteField}>
        <label className={form.label} htmlFor={`${id}-email`}>
          Email address
        </label>
        <input
          ref={emailRef}
          id={`${id}-email`}
          className={form.input}
          type="email"
          autoComplete="off"
          required
          maxLength={MAX_EMAIL_LENGTH}
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            setEditedAfter(state);
          }}
          aria-invalid={addressRefused}
          aria-describedby={hasError ? `${errorId} ${hintId}` : hintId}
        />
        <p id={hintId} className={form.hint}>
          The identity provider sends the invitation. The address is not kept here.
        </p>
      </div>
      <div className={styles.inviteField}>
        <label className={form.label} htmlFor={`${id}-role`}>
          Role
        </label>
        <select
          id={`${id}-role`}
          className={form.select}
          value={role}
          onChange={(event) => setChosen(event.target.value)}
        >
          {roles.map((option) => (
            <option key={option} value={option}>
              {label(option)}
            </option>
          ))}
        </select>
      </div>
      <div className={styles.inviteField}>
        {/* Keeps the button level with the fields, whose labels sit above them. */}
        <span className={form.label} aria-hidden="true">
          &nbsp;
        </span>
        <Button type="submit" variant="primary" size="md" aria-disabled={pending}>
          {pending ? "Sending…" : "Send invitation"}
        </Button>
      </div>
      {hasError && (
        <p id={errorId} className={styles.inviteError} role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
