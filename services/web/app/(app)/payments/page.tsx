import Link from "next/link";
import { Button } from "../../../components/ui/Button";
import { Card } from "../../../components/ui/Card";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { listPayments } from "../../../lib/api/client";
import { requireActive } from "../../../lib/api/session";
import { PaymentsTable } from "./payments-table";

export const metadata = { title: "Payments — Acme Pay" };

type SearchParams = Promise<{ cursor?: string }>;

export default async function PaymentsPage({ searchParams }: { searchParams: SearchParams }) {
  const { merchant } = await requireActive();
  const { cursor } = await searchParams;
  const page = await listPayments(merchant.merchant_id, cursor);

  return (
    <>
      <PageHeader
        title="Payments"
        description="Every test-mode payment for this merchant, newest first."
      />
      <Card flush>
        {page.data.length === 0 ? (
          <EmptyState
            title="No payments yet"
            description="Payments created through the API will appear here."
          />
        ) : (
          <PaymentsTable payments={page.data} />
        )}
      </Card>
      {page.nextCursor !== null && (
        <div style={{ marginTop: "var(--space-4)", display: "flex", justifyContent: "center" }}>
          <Button asChild variant="secondary" size="sm">
            <Link href={`/payments?cursor=${encodeURIComponent(page.nextCursor)}`}>Load older</Link>
          </Button>
        </div>
      )}
    </>
  );
}
