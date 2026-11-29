"use client";

import { Dialog } from "radix-ui";
import { type FormEvent, startTransition, useActionState, useId, useState } from "react";
import { Button } from "../../../../components/ui/Button";
import form from "../../../../components/ui/form.module.css";
import { REFUND_REASONS } from "../../../../lib/api/types";
import { label } from "../../../../lib/format";
import { type RefundFormState, refundPayment } from "../../../../lib/refund-actions";
import styles from "./refund-dialog.module.css";

type Props = {
  paymentId: string;
  currency: string;
  /** What is left to refund, as text for the person ("€42.00"). */
  leftToRefund: string;
  /** The same amount as the field's starting value ("42.00"). */
  startingAmount: string;
  /**
   * Sent with the request so that sending it twice refunds once. Made on the
   * server when the page is rendered; the form takes a new one only when the
   * server says the old one is spent.
   */
  idempotencyKey: string;
};

export function RefundDialog(props: Props) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button variant="secondary" size="sm">
          Refund
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        {/* Mounted only while the dialog is open, so every opening starts from a
            clean form: no old error, no old key, nothing locked. */}
        <RefundContent {...props} onDone={() => setOpen(false)} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type ContentProps = Props & { onDone: () => void };

function RefundContent({
  paymentId,
  currency,
  leftToRefund,
  startingAmount,
  idempotencyKey,
  onDone,
}: ContentProps) {
  const id = useId();
  // The form's fields live here, and the request is built from them, because
  // React 19 resets a form that is given an `action` after every run of it,
  // including one that failed: a typed 5.00 would turn back into the whole
  // remainder and the next click would refund all of it. Submitting by hand, in
  // a transition, keeps the pending state and skips the reset.
  const [amount, setAmount] = useState(startingAmount);
  const [reason, setReason] = useState("");
  const [key, setKey] = useState(idempotencyKey);

  const [state, action, pending] = useActionState<RefundFormState, FormData>(
    async (previous, data) => {
      const next = await refundPayment(paymentId, previous, data);
      if (next.key !== undefined) {
        setKey(next.key);
      }
      if (next.done) {
        onDone();
      }
      return next;
    },
    {},
  );

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData();
    data.set("amount", amount);
    data.set("reason", reason);
    data.set("key", key);
    startTransition(() => {
      action(data);
    });
  };

  const locked = state.locked === true;
  const amountId = `${id}-amount`;
  const errorId = `${id}-error`;
  const invalidAmount = state.invalidAmount === true;

  return (
    <Dialog.Content
      className={styles.content}
      // Closing while the request is out would leave its answer with nowhere to go.
      onEscapeKeyDown={(event) => pending && event.preventDefault()}
      onInteractOutside={(event) => pending && event.preventDefault()}
    >
      <Dialog.Title className={styles.title}>Refund this payment</Dialog.Title>
      <Dialog.Description className={styles.description}>
        This sends money back to the customer and cannot be undone. {leftToRefund} is left to
        refund.
      </Dialog.Description>

      <form className={form.form} onSubmit={submit} noValidate>
        <div className={form.field}>
          <label className={form.label} htmlFor={amountId}>
            Amount ({currency})
          </label>
          <input
            id={amountId}
            className={form.input}
            inputMode="decimal"
            autoComplete="off"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            readOnly={locked}
            required
            aria-invalid={invalidAmount}
            aria-describedby={invalidAmount ? errorId : undefined}
          />
        </div>
        <div className={form.field}>
          <label className={form.label} htmlFor={`${id}-reason`}>
            Reason
          </label>
          <select
            id={`${id}-reason`}
            className={form.select}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            disabled={locked}
          >
            <option value="">No reason given</option>
            {REFUND_REASONS.map((value) => (
              <option key={value} value={value}>
                {label(value)}
              </option>
            ))}
          </select>
        </div>
        {locked && (
          <p className={form.hint}>
            The amount and reason are locked to the request that was just sent. Close this window to
            start over.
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
          <Button type="submit" variant="danger" size="md" disabled={pending}>
            {pending ? "Refunding…" : "Refund"}
          </Button>
        </div>
      </form>
    </Dialog.Content>
  );
}
