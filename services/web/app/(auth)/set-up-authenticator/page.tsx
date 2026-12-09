import { redirect } from "next/navigation";
import { Button } from "../../../components/ui/Button";
import { signOut } from "../../../lib/actions";
import { requireSession } from "../../../lib/api/session";
import { authenticatorState } from "../../../lib/second-factor";
import { TWO_FACTOR_UNAVAILABLE } from "../../../lib/step-up-messages";
import styles from "../login/login.module.css";
import { Enrolment } from "../step-up/step-up-forms";

export const metadata = { title: "Set up two-factor authentication — Acme Pay" };

const AFTER_SETUP = "/payments";
// The codes that stand in for the app are made while the person still has it in their hand.
const AFTER_ENROLMENT = "/account/recovery-codes?setup=1";

export default async function SetUpAuthenticatorPage() {
  await requireSession();
  const state = await authenticatorState();
  if (state === "ready") {
    redirect(AFTER_SETUP);
  }

  return (
    <main className={styles.screen}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>Acme Pay</span>
          <span className={styles.testTag}>Test mode</span>
        </div>
        <h1 className={styles.heading}>Set up two-factor authentication</h1>
        {state === "unavailable" ? (
          <p className={styles.sub}>{TWO_FACTOR_UNAVAILABLE}</p>
        ) : (
          <>
            <p className={styles.sub}>
              Your password alone is not enough to use this dashboard. Add an authenticator app now;
              you will only do this once.
            </p>
            <Enrolment next={AFTER_ENROLMENT} />
          </>
        )}
        <form action={signOut}>
          <Button type="submit" variant="ghost" size="md" className={styles.submit}>
            Sign out
          </Button>
        </form>
      </div>
    </main>
  );
}
