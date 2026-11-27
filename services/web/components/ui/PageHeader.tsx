import type { ReactNode } from "react";
import styles from "./PageHeader.module.css";

type Props = {
  title: string;
  description?: string;
  /** Optional leading element, e.g. a back link. */
  lead?: ReactNode;
  /** Right-aligned actions. */
  actions?: ReactNode;
};

export function PageHeader({ title, description, lead, actions }: Props) {
  return (
    <header className={styles.header}>
      <div className={styles.titles}>
        {lead}
        <h1 className={styles.title}>{title}</h1>
        {description !== undefined && <p className={styles.description}>{description}</p>}
      </div>
      {actions !== undefined && <div className={styles.actions}>{actions}</div>}
    </header>
  );
}
