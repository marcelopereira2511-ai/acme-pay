import Link from "next/link";
import { Button } from "../../../components/ui/Button";
import form from "../../../components/ui/form.module.css";
import { AUDIT_ACTIONS } from "../../../lib/audit";
import styles from "./audit.module.css";

/**
 * A plain GET form, as the payments filters are: it works with no script and the filter
 * ends up in the address. An action the page does not list (one written by newer code) is
 * kept as an option while it is the one in use, so it can be seen and cleared.
 */
export function AuditFilterForm({ action }: { action: string | undefined }) {
  const listed = AUDIT_ACTIONS.some((known) => known.value === action);
  return (
    <search aria-label="Filter the audit log">
      <form className={styles.filters} method="get" action="/audit">
        <div className={form.field}>
          <label className={form.label} htmlFor="audit-action">
            Action
          </label>
          <select
            id="audit-action"
            name="action"
            className={form.input}
            defaultValue={action ?? ""}
          >
            <option value="">All actions</option>
            {AUDIT_ACTIONS.map((known) => (
              <option key={known.value} value={known.value}>
                {known.label}
              </option>
            ))}
            {action !== undefined && !listed && <option value={action}>{action}</option>}
          </select>
        </div>
        <div className={styles.actions}>
          <Button type="submit" variant="secondary" size="md">
            Apply filter
          </Button>
          {action !== undefined && (
            <Button asChild variant="ghost" size="md">
              <Link href="/audit">Clear filter</Link>
            </Button>
          )}
        </div>
      </form>
    </search>
  );
}
