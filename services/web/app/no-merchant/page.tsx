import Link from "next/link";
import { redirect } from "next/navigation";
import { Button } from "../../components/ui/Button";
import { signOut } from "../../lib/actions";
import { listMyInvitations, UnauthorizedError } from "../../lib/api/client";
import { requireSession } from "../../lib/api/session";
import styles from "../(auth)/login/login.module.css";
import { CreateMerchantForm } from "./create-merchant-form";

export const metadata = { title: "No merchant — Acme Pay" };

export default async function NoMerchantPage() {
  const me = await requireSession();
  if (me.memberships.length > 0) {
    redirect("/payments");
  }
  // The terms come first: the API refuses to make a merchant for a person who has not accepted them.
  if (!me.terms.accepted) {
    redirect("/terms");
  }

  // Someone invited to a merchant has no merchant of their own yet: this is where they land.
  // A session that ran out is the sign-in's to handle; any other failure is said, not hidden: the
  // notice below is what keeps an invited person from making a merchant of their own by mistake.
  const invitations = await listMyInvitations().catch((error: unknown) => {
    if (error instanceof UnauthorizedError) {
      throw error;
    }
    return undefined;
  });

  return (
    <main className={styles.screen}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>Acme Pay</span>
          <span className={styles.testTag}>Test mode</span>
        </div>
        <h1 className={styles.heading}>Create your merchant</h1>
        <p className={styles.sub}>
          This account does not belong to any merchant yet. Create one to start, or ask an owner to
          add you to theirs and sign in again.
        </p>
        {invitations === undefined && (
          <p className={styles.notice}>
            We could not check for invitations. Reload before creating a merchant if you were
            invited to one.
          </p>
        )}
        {invitations !== undefined && invitations.length > 0 && (
          <p className={styles.notice}>
            You have {invitations.length} pending{" "}
            {invitations.length === 1 ? "invitation" : "invitations"}.{" "}
            <Link href="/invitations">See {invitations.length === 1 ? "it" : "them"}</Link>, and do
            not create a merchant of your own if you meant to join one.
          </p>
        )}
        <CreateMerchantForm />
        <form action={signOut}>
          <Button type="submit" variant="secondary" size="md" className={styles.submit}>
            Sign out
          </Button>
        </form>
        <p className={styles.footLink}>
          <Link href="/account">Your data and account</Link>
        </p>
      </div>
    </main>
  );
}
