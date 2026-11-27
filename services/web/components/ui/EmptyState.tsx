import type { ReactNode } from "react";
import styles from "./EmptyState.module.css";

type Props = {
  title: string;
  description?: string;
  children?: ReactNode;
};

/** Shown in place of a table or section when there is nothing to list. */
export function EmptyState({ title, description, children }: Props) {
  return (
    <div className={styles.empty}>
      <p className={styles.title}>{title}</p>
      {description !== undefined && <p className={styles.description}>{description}</p>}
      {children}
    </div>
  );
}
