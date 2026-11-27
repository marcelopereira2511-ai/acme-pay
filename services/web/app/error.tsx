"use client";

import { Button } from "../components/ui/Button";
import styles from "./(auth)/login/login.module.css";

/** The root error boundary: a failed render or data read lands here, not a blank page. */
export default function ErrorBoundary({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className={styles.screen}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>Acme Pay</span>
          <span className={styles.testTag}>Test mode</span>
        </div>
        <h1 className={styles.heading}>Something went wrong</h1>
        <p className={styles.sub}>The page could not be loaded. Try again in a moment.</p>
        <Button variant="primary" size="md" className={styles.submit} onClick={() => reset()}>
          Try again
        </Button>
      </div>
    </main>
  );
}
