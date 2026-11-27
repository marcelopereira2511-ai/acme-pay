import Link from "next/link";
import { Button } from "../components/ui/Button";
import styles from "./(auth)/login/login.module.css";

export const metadata = { title: "Not found — Acme Pay" };

export default function NotFound() {
  return (
    <main className={styles.screen}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>Acme Pay</span>
          <span className={styles.testTag}>Test mode</span>
        </div>
        <h1 className={styles.heading}>Not found</h1>
        <p className={styles.sub}>That page, or that payment, does not exist for this merchant.</p>
        <Button asChild variant="primary" size="md" className={styles.submit}>
          <Link href="/payments">Back to payments</Link>
        </Button>
      </div>
    </main>
  );
}
