import type { ReactNode } from "react";
import type { Membership } from "../../lib/api/client";
import { AccountMenu } from "./AccountMenu";
import styles from "./AppShell.module.css";
import { Nav } from "./Nav";

type Props = {
  active: Membership;
  merchants: readonly Membership[];
  /** How many notifications the person has not read, for the navigation. */
  unread?: number;
  children: ReactNode;
};

export function AppShell({ active, merchants, unread = 0, children }: Props) {
  return (
    <div className={styles.shell}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <aside className={styles.sidebar}>
        <div className={styles.brand}>
          <span className={styles.wordmark}>Acme Pay</span>
          <span className={styles.testTag} title="No real money, no card data">
            Test mode
          </span>
        </div>
        <Nav role={active.role} unread={unread} />
        <div className={styles.account}>
          <AccountMenu active={active} merchants={merchants} />
        </div>
      </aside>
      <main id="main" className={styles.main}>
        <div className={styles.content}>{children}</div>
      </main>
    </div>
  );
}
