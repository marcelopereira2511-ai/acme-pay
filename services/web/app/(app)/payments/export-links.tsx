import { EXPORT_KINDS, type ExportKind, exportSearch } from "../../../lib/export-rules";
import type { PaymentFilters } from "../../../lib/payment-filters";
import styles from "./filters.module.css";

const LABELS: Readonly<Record<ExportKind, string>> = {
  payments: "Payments",
  reconciliation: "Reconciliation",
  ledger: "Ledger",
};

/**
 * Links to the CSV files (ADR 0038). They are plain links and not downloads: a file that cannot be
 * made comes back as a page with a notice, which a download attribute would save as a file. The
 * payments and the reconciliation carry the list's filters, the ledger its dates.
 */
export function ExportLinks({ filters }: { filters: PaymentFilters }) {
  return (
    <nav className={styles.exports} aria-label="Export as CSV">
      <span className={styles.exportsLabel}>Export as CSV, with the current filters:</span>
      <ul className={styles.exportsList}>
        {EXPORT_KINDS.map((kind) => (
          <li key={kind}>
            <a href={`/exports/${kind}${exportSearch(kind, filters)}`}>{LABELS[kind]}</a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
