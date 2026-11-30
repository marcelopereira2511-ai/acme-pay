import Link from "next/link";
import type { ReactNode } from "react";
import { Button } from "../../components/ui/Button";
import { signOut } from "../../lib/actions";
import { accountState } from "../../lib/api/session";
import styles from "./account-shell.module.css";

/**
 * The frame of the account page. It asks only for a session, not for a merchant
 * or accepted terms, because the people who most need to export or delete their
 * data may have neither, and because after an erasure that stopped half way no
 * other page will open.
 */
export default async function AccountLayout({ children }: { children: ReactNode }) {
  const state = await accountState();
  const canReturn =
    state.kind === "active" && state.me.memberships.length > 0 && state.me.terms.accepted;

  return (
    <div className={styles.shell}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <header className={styles.bar}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>Acme Pay</span>
          <span className={styles.testTag} title="No real money, no card data">
            Test mode
          </span>
        </div>
        <nav className={styles.nav} aria-label="Account">
          {canReturn && (
            <Link className={styles.link} href="/payments">
              Back to the dashboard
            </Link>
          )}
          <form action={signOut}>
            <Button type="submit" variant="ghost" size="sm">
              Sign out
            </Button>
          </form>
        </nav>
      </header>
      <main id="main" className={styles.main}>
        {children}
      </main>
    </div>
  );
}
