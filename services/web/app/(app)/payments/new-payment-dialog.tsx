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
import { Button } from "../../../components/ui/Button";
import form from "../../../components/ui/form.module.css";
import { createPayment, type NewPaymentState } from "../../../lib/payment-actions";
import { MAX_DESCRIPTION_LENGTH, PAYMENT_CURRENCY } from "../../../lib/payment-create";
import styles from "./[id]/refund-dialog.module.css";

type Props = {
  /** The merchant the page shows; the action refuses to act if the session is on another. */
  merchantId: string;
  /**
   * Sent with the request so that sending it twice creates one payment. Made on the server when
   * the page is rendered; the form takes a new one only when the server says the old one is spent.
   */
  idempotencyKey: string;
};

export function NewPaymentDialog(props: Props) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button variant="primary" size="sm">
          New payment
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        {/* Mounted only while the dialog is open, so every opening starts from a clean form:
            no old error, nothing locked. */}
        <NewPaymentContent {...props} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function NewPaymentContent({ merchantId, idempotencyKey }: Props) {
  const id = useId();
  // The fields live here and the request is built from them, because React 19 resets a form that
  // is given an `action` after every run of it, including one that failed: what was typed would
  // be gone and the next click would send an empty form. Submitting by hand, in a transition,
  // keeps the pending state and skips the reset.
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [key, setKey] = useState(idempotencyKey);
  const amountField = useRef<HTMLInputElement>(null);
  const descriptionField = useRef<HTMLInputElement>(null);

  const [state, action, pending] = useActionState<NewPaymentState, FormData>(
    async (previous, data) => {
      const next = await createPayment(merchantId, previous, data);
      if (next.key !== undefined) {
        setKey(next.key);
      }
      return next;
    },
    {},
  );

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData();
    data.set("amount", amount);
    data.set("description", description);
    data.set("key", key);
    startTransition(() => {
      action(data);
    });
  };

  // A refusal about a field: put the cursor in it, so a keyboard user is not left on a button that
  // was disabled under them. Not for a refusal about nothing in particular.
  useEffect(() => {
    if (state.error === undefined) {
      return;
    }
    if (state.field === "amount") {
      amountField.current?.focus();
    } else if (state.field === "description") {
      descriptionField.current?.focus();
    }
  }, [state]);

  const locked = state.locked === true;
  // While a request is out the fields are what was sent: changing them would make a lock after a
  // failed answer show text that was never sent.
  const fixed = locked || pending;
  const errorId = `${id}-error`;
  const aboutAmount = state.field === "amount";
  const aboutDescription = state.field === "description";

  return (
    <Dialog.Content
      className={styles.content}
      // Closing while the request is out would leave its answer with nowhere to go.
      onEscapeKeyDown={(event) => pending && event.preventDefault()}
      onInteractOutside={(event) => pending && event.preventDefault()}
    >
      <Dialog.Title className={styles.title}>New payment</Dialog.Title>
      <Dialog.Description className={styles.description}>
        Creates a test-mode payment for this merchant. No real money moves; the customer pays on the
        provider&apos;s test page.
      </Dialog.Description>

      <form className={form.form} onSubmit={submit} noValidate>
        <div className={form.field}>
          <label className={form.label} htmlFor={`${id}-amount`}>
            Amount ({PAYMENT_CURRENCY})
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
            aria-invalid={aboutAmount}
            aria-describedby={aboutAmount ? errorId : undefined}
          />
        </div>
        <div className={form.field}>
          <label className={form.label} htmlFor={`${id}-description`}>
            Description
          </label>
          <input
            id={`${id}-description`}
            ref={descriptionField}
            className={form.input}
            autoComplete="off"
            maxLength={MAX_DESCRIPTION_LENGTH}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            readOnly={fixed}
            required
            aria-invalid={aboutDescription}
            aria-describedby={aboutDescription ? errorId : undefined}
          />
        </div>
        {locked && (
          <p className={form.hint}>
            The fields are locked to the request that was just sent. Close this window to start
            over.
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
          <Button type="submit" variant="primary" size="md" disabled={pending}>
            {pending ? "Creating…" : "Create payment"}
          </Button>
        </div>
      </form>
    </Dialog.Content>
  );
}
