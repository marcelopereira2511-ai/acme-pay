import Link from "next/link";
import { Button } from "../../../components/ui/Button";
import form from "../../../components/ui/form.module.css";
import { PAYMENT_STATUSES } from "../../../lib/api/types";
import { label } from "../../../lib/format";
import { hasFilters, MAX_SEARCH_LENGTH, type PaymentFilters } from "../../../lib/payment-filters";
import styles from "./filters.module.css";

/**
 * A plain GET form: it works with no script, the filters end up in the address, and a
 * page of results can be bookmarked or sent to someone. The page reads them back the
 * same way, whatever was typed into the address by hand.
 */
export function PaymentsFilterForm({ filters }: { filters: PaymentFilters }) {
  return (
    <search aria-label="Filter payments">
      <form className={styles.filters} method="get" action="/payments">
        <div className={form.field}>
          <label className={form.label} htmlFor="payments-q">
            Search
          </label>
          <input
            id="payments-q"
            name="q"
            type="search"
            className={form.input}
            defaultValue={filters.q}
            maxLength={MAX_SEARCH_LENGTH}
            autoComplete="off"
            aria-describedby="payments-q-hint"
          />
          <p id="payments-q-hint" className={form.hint}>
            Payment id, provider id or description
          </p>
        </div>

        <fieldset className={styles.statuses}>
          <legend className={form.label}>Status</legend>
          <div className={styles.statusList}>
            {PAYMENT_STATUSES.map((status) => (
              <label key={status} className={styles.statusOption}>
                <input
                  type="checkbox"
                  name="status"
                  value={status}
                  defaultChecked={filters.statuses.includes(status)}
                />
                {label(status)}
              </label>
            ))}
          </div>
        </fieldset>

        <div className={form.field}>
          <label className={form.label} htmlFor="payments-from">
            From
          </label>
          <input
            id="payments-from"
            name="from"
            type="date"
            className={form.input}
            defaultValue={filters.from}
          />
        </div>
        <div className={form.field}>
          <label className={form.label} htmlFor="payments-to">
            To
          </label>
          <input
            id="payments-to"
            name="to"
            type="date"
            className={form.input}
            defaultValue={filters.to}
          />
        </div>

        <div className={styles.actions}>
          <Button type="submit" variant="secondary" size="md">
            Apply filters
          </Button>
          {hasFilters(filters) && (
            <Button asChild variant="ghost" size="md">
              <Link href="/payments">Clear filters</Link>
            </Button>
          )}
        </div>
      </form>
    </search>
  );
}
