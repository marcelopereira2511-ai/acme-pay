"use client";

import { Dialog } from "radix-ui";
import {
  type FormEvent,
  startTransition,
  useActionState,
  useCallback,
  useEffect,
  useId,
  useState,
} from "react";
import { Button } from "../../../components/ui/Button";
import form from "../../../components/ui/form.module.css";
import { ROLES, type Role } from "../../../lib/api/types";
import { label } from "../../../lib/format";
import { changeMemberRole, removeMember, type TeamActionState } from "../../../lib/team-actions";
import dialog from "./member-dialog.module.css";
import styles from "./team.module.css";

const SHORT_ID_LENGTH = 8;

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
 * What the page offers, which is only what the API would allow: it still decides.
 * Owners and admins manage the team; nobody changes or removes themselves; only an
 * owner touches an owner or gives that role; the demo merchant's team is read-only.
 */
function canManage({
  memberRole,
  actorRole,
  isSelf,
  isDemo,
}: Pick<Props, "memberRole" | "actorRole" | "isSelf" | "isDemo">): boolean {
  if (isDemo || isSelf || (actorRole !== "owner" && actorRole !== "admin")) {
    return false;
  }
  return memberRole !== "owner" || actorRole === "owner";
}

export function MemberActions(props: Props) {
  if (!canManage(props)) {
    return null;
  }
  const short = props.userId.slice(0, SHORT_ID_LENGTH);
  const assignable = props.actorRole === "owner" ? ROLES : ROLES.filter((role) => role !== "owner");

  return (
    <div className={styles.actions}>
      <RoleForm
        merchantId={props.merchantId}
        userId={props.userId}
        short={short}
        current={props.memberRole}
        options={assignable}
      />
      <RemoveDialog merchantId={props.merchantId} userId={props.userId} short={short} />
    </div>
  );
}

type RoleFormProps = {
  merchantId: string;
  userId: string;
  short: string;
  current: Role;
  options: readonly Role[];
};

function RoleForm({ merchantId, userId, short, current, options }: RoleFormProps) {
  const id = useId();
  // The choice lives in state and the request is built from it, as in the refund dialog:
  // React 19 resets a form given an `action` after every run, a select included, and a
  // person whose change was refused should not have to choose again.
  const [role, setRole] = useState<Role>(current);
  const [state, action, pending] = useActionState<TeamActionState, FormData>(
    (previous, data) => changeMemberRole(merchantId, userId, previous, data),
    {},
  );

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData();
    data.set("role", role);
    startTransition(() => {
      action(data);
    });
  };

  const errorId = `${id}-error`;
  return (
    <form className={styles.roleForm} onSubmit={submit} noValidate>
      <select
        className={form.select}
        aria-label={`Role of ${short}`}
        aria-describedby={state.error === undefined ? undefined : errorId}
        value={role}
        disabled={pending}
        onChange={(event) => setRole(event.target.value as Role)}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {label(option)}
          </option>
        ))}
      </select>
      <Button
        type="submit"
        variant="secondary"
        size="sm"
        aria-label={`Save role of ${short}`}
        disabled={pending || role === current}
      >
        {pending ? "Saving…" : "Save"}
      </Button>
      {state.error !== undefined && (
        <p id={errorId} className={form.error} role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}

function RemoveDialog({
  merchantId,
  userId,
  short,
}: {
  merchantId: string;
  userId: string;
  short: string;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button variant="danger" size="sm" aria-label={`Remove member ${short}`}>
          Remove
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className={dialog.overlay} />
        {/* Mounted only while the dialog is open, so every opening starts clean. */}
        <RemoveContent merchantId={merchantId} userId={userId} short={short} onDone={close} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type RemoveContentProps = {
  merchantId: string;
  userId: string;
  short: string;
  onDone: () => void;
};

function RemoveContent({ merchantId, userId, short, onDone }: RemoveContentProps) {
  const id = useId();
  const [state, action, pending] = useActionState<TeamActionState, FormData>(
    (previous, data) => removeMember(merchantId, userId, previous, data),
    {},
  );

  useEffect(() => {
    if (state.done === true) {
      onDone();
    }
  }, [state.done, onDone]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    startTransition(() => {
      action(new FormData());
    });
  };

  const errorId = `${id}-error`;
  return (
    <Dialog.Content
      className={dialog.content}
      // Closing while the request is out would leave its answer with nowhere to go.
      onEscapeKeyDown={(event) => pending && event.preventDefault()}
      onInteractOutside={(event) => pending && event.preventDefault()}
    >
      <Dialog.Title className={dialog.title}>Remove this member?</Dialog.Title>
      <Dialog.Description className={dialog.description}>
        Member {short} loses access to this merchant as soon as you confirm. What they did stays in
        the audit log.
      </Dialog.Description>
      <form className={form.form} onSubmit={submit} noValidate>
        {state.error !== undefined && (
          <p id={errorId} className={form.error} role="alert">
            {state.error}
          </p>
        )}
        <div className={form.actions}>
          <Dialog.Close asChild>
            <Button variant="ghost" size="md" disabled={pending}>
              Cancel
            </Button>
          </Dialog.Close>
          <Button type="submit" variant="danger" size="md" disabled={pending}>
            {pending ? "Removing…" : "Remove member"}
          </Button>
        </div>
      </form>
    </Dialog.Content>
  );
}
