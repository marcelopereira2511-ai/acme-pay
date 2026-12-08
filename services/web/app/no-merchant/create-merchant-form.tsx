"use client";

import { useActionState } from "react";
import { Button } from "../../components/ui/Button";
import { createMerchant, type MerchantActionState } from "../../lib/merchant-actions";
import { MAX_MERCHANT_NAME_LENGTH } from "../../lib/merchant-name";
import styles from "../(auth)/login/login.module.css";

/** Asks for the name and makes the merchant; the person becomes its owner. */
export function CreateMerchantForm() {
  const [state, action, pending] = useActionState(
    (previous: MerchantActionState, formData: FormData) => createMerchant(previous, formData),
    {},
  );
  const hasError = state.error !== undefined;

  return (
    <form className={styles.form} action={action} noValidate>
      <div className={styles.field}>
        <label className={styles.label} htmlFor="merchant-name">
          Merchant name
        </label>
        <input
          id="merchant-name"
          name="name"
          type="text"
          autoComplete="organization"
          required
          maxLength={MAX_MERCHANT_NAME_LENGTH}
          className={styles.input}
          aria-invalid={hasError}
          aria-describedby={hasError ? "merchant-error" : "merchant-hint"}
        />
        <p id="merchant-hint" className={styles.hint}>
          The name of your shop or business. You become its owner and can invite others later.
        </p>
      </div>
      {hasError && (
        <p id="merchant-error" className={styles.error} role="alert">
          {state.error}
        </p>
      )}
      <Button
        type="submit"
        variant="primary"
        size="md"
        className={styles.submit}
        disabled={pending}
      >
        {pending ? "Creating…" : "Create merchant"}
      </Button>
    </form>
  );
}
