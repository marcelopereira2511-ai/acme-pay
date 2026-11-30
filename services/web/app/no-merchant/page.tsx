import Link from "next/link";
import { Button } from "../../components/ui/Button";
import { signOut } from "../../lib/actions";
import styles from "../(auth)/login/login.module.css";

export const metadata = { title: "No merchant — Acme Pay" };

export default function NoMerchantPage() {
  return (
    <main className={styles.screen}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>Acme Pay</span>
          <span className={styles.testTag}>Test mode</span>
        </div>
        <h1 className={styles.heading}>No merchant</h1>
        <p className={styles.sub}>
          This account does not belong to any merchant yet. Ask an owner to add you to one, then
          sign in again.
        </p>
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
