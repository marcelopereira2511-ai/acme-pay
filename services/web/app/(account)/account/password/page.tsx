import Link from "next/link";
import { redirect } from "next/navigation";
import { NewPasswordForm } from "../../../../components/forms/NewPasswordForm";
import { Card } from "../../../../components/ui/Card";
import { PageHeader } from "../../../../components/ui/PageHeader";
import { usePreviewFixtures } from "../../../../lib/env";
import { changePassword } from "../../../../lib/password-actions";
import { passwordSession } from "../../../../lib/password-session";
import { stepUpUrl } from "../../../../lib/redirect";
import styles from "../account.module.css";

export const metadata = { title: "Change password — Acme Pay" };

const THIS_PAGE = "/account/password";

/**
 * Changing the password of the signed-in person. The code from the authenticator
 * app is asked for before the form is shown, so nobody types a password and is then
 * sent away to enter a code.
 */
export default async function ChangePasswordPage() {
  if (!usePreviewFixtures) {
    const session = await passwordSession();
    if (session === "none") {
      redirect("/login");
    }
    if (session === "step_up") {
      redirect(stepUpUrl(THIS_PAGE));
    }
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
            Your other devices are signed out when you save it.{" "}
            <Link href="/account">Back to your account</Link>
          </p>
        </Card>
      </div>
    </>
  );
}
