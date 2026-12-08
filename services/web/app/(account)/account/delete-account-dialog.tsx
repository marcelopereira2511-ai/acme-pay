"use client";

import { Dialog } from "radix-ui";
import { type FormEvent, startTransition, useActionState, useId, useState } from "react";
import { Button } from "../../../components/ui/Button";
import styles from "../../../components/ui/dialog.module.css";
import form from "../../../components/ui/form.module.css";
import { type DeleteAccountState, deleteAccount } from "../../../lib/account-actions";
import { CONFIRM_WORD, confirmsDeletion } from "../../../lib/account-confirm";

export function DeleteAccountDialog() {
  const [open, setOpen] = useState(false);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button variant="danger" size="md">
          Delete account…
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        {/* Mounted only while the dialog is open, so every opening starts from a
            clean form: no old error, nothing typed. */}
        <DeleteContent />
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function DeleteContent() {
  const id = useId();
  // The word lives in state and the request is built from it, as in the refund
  // dialog: React 19 resets a form given an `action` after every run, and a
  // person who has to try again should not have to type it again.
  const [typed, setTyped] = useState("");
  const [state, action, pending] = useActionState<DeleteAccountState, FormData>(
    (previous, data) => deleteAccount(previous, data),
    {},
  );

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData();
    data.set("confirm", typed);
    startTransition(() => {
      action(data);
    });
  };

  const matches = confirmsDeletion(typed);
  const inputId = `${id}-confirm`;
  const errorId = `${id}-error`;

  return (
    <Dialog.Content
      className={styles.content}
      // Closing while the request is out would leave its answer with nowhere to go.
      onEscapeKeyDown={(event) => pending && event.preventDefault()}
      onInteractOutside={(event) => pending && event.preventDefault()}
    >
      <Dialog.Title className={styles.title}>Delete your account</Dialog.Title>
      <Dialog.Description className={styles.description}>
        This removes your sign-in and your memberships, and it cannot be undone. Payments, refunds
        and the audit log are the merchants' records: they stay, with an id that no longer leads to
        you.
      </Dialog.Description>

      <form className={form.form} onSubmit={submit} noValidate>
        <div className={form.field}>
          <label className={form.label} htmlFor={inputId}>
            Type "{CONFIRM_WORD}" to confirm
          </label>
          <input
            id={inputId}
            className={form.input}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            aria-describedby={state.error === undefined ? undefined : errorId}
          />
        </div>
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
          <Button type="submit" variant="danger" size="md" disabled={pending || !matches}>
            {pending ? "Deleting…" : state.retry ? "Try again" : "Delete account"}
          </Button>
        </div>
      </form>
    </Dialog.Content>
  );
}
