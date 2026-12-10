import clsx from "clsx";
import type { Balance } from "../../../lib/api/types";
import { formatMoney } from "../../../lib/format";
import styles from "./balance.module.css";

type Props = { balance: Balance };

/**
 * What the merchant is owed, and where it came from. The API reads it from the ledger; nothing
 * here adds or subtracts. A balance below zero is said in words as well as shown in red: a
 * dispute or a refund can take it there after a payout (ADR 0044).
 */
export function BalanceFigures({ balance }: Props) {
  const money = (minor: number) => formatMoney(minor, balance.currency);
  const negative = balance.available_minor < 0;
  return (
    <>
      <dl className={styles.figures} aria-label="Balance">
        <div className={clsx(styles.figure, styles.available, negative && styles.negative)}>
          <dt>Available</dt>
          <dd>
            {money(balance.available_minor)}
            {negative && <span className="sr-only"> (below zero)</span>}
          </dd>
        </div>
        <div className={styles.figure}>
          <dt>Captured</dt>
          <dd>{money(balance.captured_minor)}</dd>
        </div>
        <div className={styles.figure}>
          <dt>Refunded</dt>
          <dd>{money(balance.refunded_minor)}</dd>
        </div>
        <div className={styles.figure}>
          <dt>Taken by disputes</dt>
          <dd>{money(balance.disputed_minor)}</dd>
        </div>
        <div className={styles.figure}>
          <dt>Paid out</dt>
          <dd>{money(balance.paid_out_minor)}</dd>
        </div>
      </dl>
      {negative && (
        <p className={styles.note}>
          The balance is below zero: a refund or a dispute came after the last payout. Payouts are
          refused until it is above zero again.
        </p>
      )}
    </>
  );
}
