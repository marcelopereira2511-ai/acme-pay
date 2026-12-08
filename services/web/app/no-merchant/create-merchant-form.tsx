"use client";

import { useActionState } from "react";
import { Button } from "../../components/ui/Button";
import { createMerchant, type MerchantActionState } from "../../lib/merchant-actions";
import { MAX_MERCHANT_NAME_LENGTH } from "../../lib/merchant-name";
import styles from "../(auth)/login/login.module.css";

const NO_STATE: MerchantActionState = {};

/** Asks for the name and makes the merchant; the person becomes its owner. */
export function CreateMerchantForm(): React.JSX.Element {
  const [state, action, pending] = useActionState(createMerchant, NO_STATE);
  const hasError = state.error !== undefined;

  return (
    <form className={styles.form} action={action} noValidate>
      <div className={styles.field}>
        <label className={styles.label} htmlFor="merchant-name">
          Merchant name
        </label>
        {/* React empties a form after every action, a failed one too: the name that was typed comes back through the state. */}
        <input
          key={state.name}
          id="merchant-name"
          name="name"
          type="text"
          autoComplete="organization"
          required
          maxLength={MAX_MERCHANT_NAME_LENGTH}
          defaultValue={state.name}
          className={styles.input}
          aria-invalid={hasError}
          aria-describedby={hasError ? "merchant-error merchant-hint" : "merchant-hint"}
        />
        <p id="merchant-hint" className={styles.hint}>
          The name of your shop or business. You become its owner and can invite others later. If
          you were invited to a merchant that already exists, do not create one: ask its owner to
          add you.
        </p>
      </div>
      {hasError && (
        <p id="merchant-error" className={styles.error} role="alert">
          {state.error}
        </p>
      )}
      {/* Not disabled while it works: a disabled button drops the keyboard focus. */}
      <Button
        type="submit"
        variant="primary"
        size="md"
        className={styles.submit}
        aria-disabled={pending}
        onClick={(event) => {
          if (pending) {
            event.preventDefault();
          }
        }}
      >
        {pending ? "Creating…" : "Create merchant"}
      </Button>
    </form>
  );
}
