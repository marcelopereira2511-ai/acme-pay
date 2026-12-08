import Link from "next/link";
import { NewPasswordForm } from "../../../../components/forms/NewPasswordForm";
import { Card } from "../../../../components/ui/Card";
import { PageHeader } from "../../../../components/ui/PageHeader";
import { usePreviewFixtures } from "../../../../lib/env";
import { changePassword } from "../../../../lib/password-actions";
import { CHANGE_FLOW } from "../../../../lib/password-flows";
import { guardPasswordPage } from "../../../../lib/password-gate";
import styles from "../account.module.css";

export const metadata = { title: "Change password — Acme Pay" };

/**
 * Changing the password of the signed-in person. The code from the authenticator
 * app is asked for before the form is shown, so that it is usually done before anything
 * is typed; the action asks again when the form is sent, because the code can age in
 * between, and the two fields are then to be typed again.
 */
export default async function ChangePasswordPage() {
  if (!usePreviewFixtures) {
    await guardPasswordPage(CHANGE_FLOW);
  }

  return (
    <>
      <PageHeader
        title="Change your password"
        description="Choose a new password for signing in."
      />
      <div className={styles.stack}>
        <Card title="New password">
          <NewPasswordForm
            action={changePassword}
            submitLabel="Change password"
            pendingLabel="Saving…"
          />
          <p className={styles.note}>
            Your other sessions are ended when you save it: they cannot be renewed, though one that
            is open right now may keep working until it expires.{" "}
            <Link href="/account">Back to your account</Link>
          </p>
        </Card>
      </div>
    </>
  );
}
