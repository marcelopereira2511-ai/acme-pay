import { EXPORT_KINDS, type ExportKind, exportSearch } from "../../../lib/export-rules";
import type { PaymentFilters } from "../../../lib/payment-filters";
import styles from "./filters.module.css";

const LABELS: Readonly<Record<ExportKind, string>> = {
  payments: "Payments CSV",
  reconciliation: "Reconciliation CSV",
  ledger: "Ledger CSV",
};

const LABEL_ID = "export-label";

/**
 * Links to the CSV files (ADR 0038). They are plain links and not downloads: a file that cannot be
 * made comes back as a page with a notice, which a download attribute would save as a file. The
 * payments and the reconciliation carry the list's filters, the ledger its dates.
 */
export function ExportLinks({ filters }: { filters: PaymentFilters }) {
  return (
    <div className={styles.exports} role="group" aria-labelledby={LABEL_ID}>
      <span id={LABEL_ID} className={styles.exportsLabel}>
        Export. The payments and the reconciliation use the current filters; the ledger, only the
        dates:
      </span>
      <ul className={styles.exportsList}>
        {EXPORT_KINDS.map((kind) => (
          <li key={kind}>
            <a href={`/exports/${kind}${exportSearch(kind, filters)}`}>{LABELS[kind]}</a>
          </li>
        ))}
      </ul>
    </div>
  );
}
