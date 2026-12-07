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
import { changeMemberRole, type TeamActionState } from "../../../lib/team-actions";
import { shortId } from "../../../lib/team-rules";
import styles from "./team.module.css";
import { useAnnounce } from "./team-status";

type Props = {
  merchantId: string;
  userId: string;
  /** The member's role as the page shows it now. */
  current: Role;
  options: readonly Role[];
};

/**
 * A member's role, and the button that saves a change of it. The choice lives in state and
 * the request is built from it, as in the refund dialog: React 19 resets a form given an
 * `action` after every run, a select included, and a person whose change was refused
 * should not have to choose again. The parent gives this a `key` of the current role, so a
 * role changed by someone else is shown instead of being sent back by the next Save.
 */
export function RoleForm({ merchantId, userId, current, options }: Props) {
  const id = useId();
  const short = shortId(userId);
  const announce = useAnnounce();
  const selectRef = useRef<HTMLSelectElement>(null);
  const handled = useRef<TeamActionState | null>(null);
  const [role, setRole] = useState<Role>(current);
  const [state, action, pending] = useActionState<TeamActionState, FormData>(
    (previous, data) => changeMemberRole(merchantId, userId, previous, data),
    {},
  );

  // Say it was done, and keep the focus where the person is: Save is off now that there is
  // nothing to save, and a focused control that turns off drops the focus to the page.
  useEffect(() => {
    if (state.done === true && handled.current !== state) {
      handled.current = state;
      announce(`Role of ${short} changed to ${label(role)}.`);
      selectRef.current?.focus();
    }
  }, [state, announce, role, short]);

  const choose = (value: string) => {
    const next = options.find((option) => option === value);
    if (next !== undefined) {
      setRole(next);
    }
  };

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
        ref={selectRef}
        className={form.select}
        aria-label={`Role of ${short}`}
        aria-describedby={state.error === undefined ? undefined : errorId}
        value={role}
        disabled={pending}
        onChange={(event) => choose(event.target.value)}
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
        // The name follows the words on the button, so it still contains what is shown.
        aria-label={pending ? `Saving role of ${short}` : `Save role of ${short}`}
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
