import Link from "next/link";
import { Button } from "../../components/ui/Button";
import { acceptTerms } from "../../lib/actions";
import { requireSession } from "../../lib/api/session";
import styles from "../(auth)/login/login.module.css";

export const metadata = { title: "Terms — Acme Pay" };

export default async function TermsPage() {
  const me = await requireSession();
  const accept = acceptTerms.bind(null, me.terms.current_version);

  return (
    <main className={styles.screen}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>Acme Pay</span>
          <span className={styles.testTag}>Test mode</span>
        </div>
        <h1 className={styles.heading}>Terms of Service</h1>
        <p className={styles.sub}>
          To use the dashboard, accept the current Terms of Service (version{" "}
          {me.terms.current_version}). The full text is provided in a later phase; this is a test
          environment with synthetic data only.
        </p>
        <form action={accept}>
          <Button type="submit" variant="primary" size="md" className={styles.submit}>
            Accept and continue
          </Button>
        </form>
        <p className={styles.footLink}>
          <Link href="/account">Not now? Your data and account</Link>
        </p>
      </div>
    </main>
  );
}
