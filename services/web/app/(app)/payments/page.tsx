import Link from "next/link";
import { Button } from "../../../components/ui/Button";
import { Card } from "../../../components/ui/Card";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { listPayments } from "../../../lib/api/client";
import { requireActive } from "../../../lib/api/session";
import { canExport, exportNotice } from "../../../lib/export-rules";
import { canCreatePayment } from "../../../lib/payment-create";
import {
  filtersToSearch,
  hasFilters,
  parsePaymentFilters,
  type SearchParams,
} from "../../../lib/payment-filters";
import { ExportLinks } from "./export-links";
import filterStyles from "./filters.module.css";
import { NewPaymentDialog } from "./new-payment-dialog";
import { PaymentsFilterForm } from "./payments-filter-form";
import { PaymentsTable } from "./payments-table";

export const metadata = { title: "Payments — Acme Pay" };

export default async function PaymentsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const { merchant } = await requireActive();
  const mayCreate = canCreatePayment(merchant.role);
  const params = await searchParams;
  // What an export that has just ended here has to say: only the route's own words.
  const notice = exportNotice(typeof params.export === "string" ? params.export : undefined);
  // A cursor that is not a single value is somebody's edit of the address: the first page.
  const cursor = typeof params.cursor === "string" ? params.cursor : undefined;
  const filters = parsePaymentFilters(params);
  const page = await listPayments(merchant.merchant_id, { cursor, filters });

  return (
    <>
      <PageHeader
        title="Payments"
        description="Every test-mode payment for this merchant, newest first."
        actions={
          mayCreate ? (
            <NewPaymentDialog
              merchantId={merchant.merchant_id}
              idempotencyKey={crypto.randomUUID()}
            />
          ) : undefined
        }
      />
      {notice !== undefined && (
        <p role="alert" className={filterStyles.notice}>
          {notice}
        </p>
      )}
      <PaymentsFilterForm filters={filters} />
      {canExport(merchant.role) && <ExportLinks filters={filters} />}
      <Card flush>
        {page.data.length === 0 ? (
          hasFilters(filters) ? (
            <EmptyState
              title="No payments match"
              description="Try fewer filters, or a wider range of dates."
            />
          ) : (
            <EmptyState
              title="No payments yet"
              description={
                mayCreate
                  ? "Payments created through the API, or with New payment, will appear here."
                  : "Payments created through the API will appear here."
              }
            />
          )
        ) : (
          <PaymentsTable payments={page.data} />
        )}
      </Card>
      {page.nextCursor !== null && (
        <div style={{ marginTop: "var(--space-4)", display: "flex", justifyContent: "center" }}>
          <Button asChild variant="secondary" size="sm">
            <Link href={`/payments${filtersToSearch(filters, page.nextCursor)}`}>Load older</Link>
          </Button>
        </div>
      )}
    </>
  );
}
