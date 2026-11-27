import { formatMoney } from "../../lib/format";
import styles from "./Money.module.css";

type Props = {
  amountMinor: number;
  currency: string;
  /** De-emphasise, e.g. a zero amount. */
  muted?: boolean;
};

/** Money, right-aligned and tabular wherever it appears in a column. */
export function Money({ amountMinor, currency, muted }: Props) {
  return (
    <span className={muted ? `tnum ${styles.muted}` : "tnum"}>
      {formatMoney(amountMinor, currency)}
    </span>
  );
}
