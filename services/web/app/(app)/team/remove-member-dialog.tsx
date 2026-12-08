"use client";

import { Dialog } from "radix-ui";
import {
  type FormEvent,
  startTransition,
  useActionState,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "../../../components/ui/Button";
import dialog from "../../../components/ui/dialog.module.css";
import form from "../../../components/ui/form.module.css";
import { removeMember, type TeamActionState } from "../../../lib/team-actions";
import { shortId } from "../../../lib/team-rules";
import { TEAM_MEMBERS_ID, useAnnounce } from "./team-status";

type Props = { merchantId: string; userId: string };

export function RemoveMemberDialog({ merchantId, userId }: Props) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button variant="danger" size="sm" aria-label={`Remove member ${shortId(userId)}`}>
          Remove
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className={dialog.overlay} />
        {/* Mounted only while the dialog is open, so every opening starts clean. */}
        <RemoveContent merchantId={merchantId} userId={userId} onDone={close} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function RemoveContent({ merchantId, userId, onDone }: Props & { onDone: () => void }) {
  const id = useId();
  const short = shortId(userId);
  const announce = useAnnounce();
  const handled = useRef<TeamActionState | null>(null);
  const removed = useRef(false);
  const [state, action, pending] = useActionState<TeamActionState>(
    (previous) => removeMember(merchantId, userId, previous),
    {},
  );

  // The row of a member who was removed is gone with the page's refresh, and the button
  // that opened this with it: say it was done, and close; where the focus goes is below.
  useEffect(() => {
    if (state.done === true && handled.current !== state) {
      handled.current = state;
      removed.current = true;
      announce(`Member ${short} removed.`);
      onDone();
    }
  }, [state, announce, onDone, short]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    startTransition(() => {
      action();
    });
  };

  const errorId = `${id}-error`;
  return (
    <Dialog.Content
      className={dialog.content}
      // Closing while the request is out would leave its answer with nowhere to go.
      onEscapeKeyDown={(event) => pending && event.preventDefault()}
      onInteractOutside={(event) => pending && event.preventDefault()}
      // Closing gives the focus back to the button that opened this. After a removal that
      // button is the row's, which is going away: the list takes the focus instead.
      onCloseAutoFocus={(event) => {
        if (removed.current) {
          event.preventDefault();
          document.getElementById(TEAM_MEMBERS_ID)?.focus();
        }
      }}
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
