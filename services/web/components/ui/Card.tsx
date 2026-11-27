import { clsx } from "clsx";
import type { ReactNode } from "react";
import styles from "./Card.module.css";

type Props = {
  title?: string;
  description?: string;
  /** Right-aligned header content, e.g. a total or an action. */
  aside?: ReactNode;
  /** Remove body padding, e.g. when the body is a full-bleed table. */
  flush?: boolean;
  className?: string;
  children: ReactNode;
};

/** A bordered surface for a section. Never nested inside another Card. */
export function Card({ title, description, aside, flush, className, children }: Props) {
  const hasHeader = title !== undefined || aside !== undefined;
  return (
    <section className={clsx(styles.card, className)}>
      {hasHeader && (
        <div className={styles.header}>
          <div>
            {title !== undefined && <h2 className={styles.title}>{title}</h2>}
            {description !== undefined && <p className={styles.description}>{description}</p>}
          </div>
          {aside !== undefined && <div className={styles.aside}>{aside}</div>}
        </div>
      )}
      <div className={flush ? undefined : styles.body}>{children}</div>
    </section>
  );
}
