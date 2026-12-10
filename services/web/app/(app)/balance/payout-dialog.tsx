"use client";

import { Dialog } from "radix-ui";
import {
  type FormEvent,
  startTransition,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useAnnounce } from "../../../components/ui/Announcer";
import { Button } from "../../../components/ui/Button";
import form from "../../../components/ui/form.module.css";
import { PAYOUT_CURRENCY } from "../../../lib/balance-rules";
import { createPayout, type PayoutFormState } from "../../../lib/payout-actions";
import styles from "../payments/[id]/refund-dialog.module.css";

type Props = {
  /** The merchant the page shows; the action refuses to act if the session is on another. */
  merchantId: string;
  /**
   * Sent with the request so that sending it twice pays out once. Made on the server when the page
   * is rendered; the form takes a new one only when the server says the old one is spent.
   */
  idempotencyKey: string;
};

export function PayoutDialog(props: Props) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button variant="primary" size="sm">
          Pay out
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        {/* Mounted only while the dialog is open, so every opening starts from a clean form. */}
        <PayoutContent {...props} onDone={() => setOpen(false)} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PayoutContent({
  merchantId,
  idempotencyKey,
  onDone,
}: Props & { readonly onDone: () => void }) {
  const id = useId();
  const announce = useAnnounce();
  // The field lives here and the request is built from it: React 19 resets a form that is given an
  // `action` after every run, a refused one included, and what was typed would be gone.
  const [amount, setAmount] = useState("");
  const [key, setKey] = useState(idempotencyKey);
  const amountField = useRef<HTMLInputElement>(null);

  const [state, action, pending] = useActionState<PayoutFormState, FormData>(
    async (previous, data) => {
      const next = await createPayout(merchantId, previous, data);
      if (next.key !== undefined) {
        setKey(next.key);
      }
      return next;
    },
    {},
  );

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // The button is busy, not off, while the request is out (an off button drops the keyboard
    // focus), so a second press is turned away here.
    if (pending) {
      return;
    }
    const data = new FormData();
    data.set("amount", amount);
    data.set("key", key);
    startTransition(() => {
      action(data);
    });
  };

  // A payout was made: it is said in the page's live region, which outlives the dialog, and the
  // dialog goes; the balance behind it is already refreshed.
  useEffect(() => {
    if (state.done === true) {
      announce("Payout made. The balance and the payouts are updated.");
      onDone();
    }
  }, [state, onDone, announce]);

  // A refusal about the amount: put the cursor in it.
  useEffect(() => {
    if (state.error !== undefined && state.invalidAmount === true) {
      amountField.current?.focus();
    }
  }, [state]);

  const locked = state.locked === true;
  // While a request is out the field is what was sent: changing it would make a lock after a
  // failed answer show an amount that was never sent.
  const fixed = locked || pending;
  const errorId = `${id}-error`;

  return (
    <Dialog.Content
      className={styles.content}
      // Closing while the request is out would leave its answer with nowhere to go.
      onEscapeKeyDown={(event) => pending && event.preventDefault()}
      onInteractOutside={(event) => pending && event.preventDefault()}
    >
      <Dialog.Title className={styles.title}>Pay out</Dialog.Title>
      <Dialog.Description className={styles.description}>
        A simulated payout of part of the balance. Nothing is paid anywhere: the payout is written
        in the ledger and the balance goes down. It asks for a recent code from your authenticator.
      </Dialog.Description>

      <form className={form.form} onSubmit={submit} noValidate>
        <div className={form.field}>
          <label className={form.label} htmlFor={`${id}-amount`}>
            Amount ({PAYOUT_CURRENCY})
          </label>
          <input
            id={`${id}-amount`}
            ref={amountField}
            className={form.input}
            inputMode="decimal"
            autoComplete="off"
            placeholder="10.50"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            readOnly={fixed}
            required
            aria-invalid={state.invalidAmount === true}
            aria-describedby={state.invalidAmount === true ? errorId : undefined}
          />
        </div>
        {locked && (
          <p className={form.hint}>
            The amount is locked to the request that was just sent. Close this window to start over.
          </p>
        )}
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
          <Button type="submit" variant="primary" size="md" aria-disabled={pending}>
            {pending ? "Paying out…" : "Pay out"}
          </Button>
        </div>
      </form>
    </Dialog.Content>
  );
}
