import type { StatusTone } from "../../lib/format";
import { label } from "../../lib/format";
import styles from "./StatusPill.module.css";

type Props = {
  status: string;
  tone: StatusTone;
};

/**
 * A status badge. Meaning is carried by the text, never by colour alone; the
 * tone and the leading dot are a second, redundant signal for quick scanning.
 */
export function StatusPill({ status, tone }: Props) {
  return (
    <span className={styles.pill} data-tone={tone}>
      <span className={styles.dot} aria-hidden="true" />
      {label(status)}
    </span>
  );
}
