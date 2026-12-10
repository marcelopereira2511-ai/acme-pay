import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "../../../components/ui/Button";
import { Card } from "../../../components/ui/Card";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { listDisputes } from "../../../lib/api/client";
import { requireActive } from "../../../lib/api/session";
import { canSeeDisputes } from "../../../lib/balance-rules";
import { DisputesTable } from "./disputes-table";

export const metadata = { title: "Disputes — Acme Pay" };

export default async function DisputesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { merchant } = await requireActive();
  if (!canSeeDisputes(merchant.role)) {
    notFound();
  }
  const params = await searchParams;
  const cursor = typeof params.cursor === "string" ? params.cursor : undefined;
  const page = await listDisputes(merchant.merchant_id, cursor);

  return (
    <>
      <PageHeader
        title="Disputes"
        description="Disputes the provider reports about this merchant's payments, newest first. The funds of a dispute are taken from the balance once it is past the warning stage, and returned if the merchant wins. Answering a dispute is done at the provider."
      />
      <Card flush>
        {page.data.length === 0 ? (
          <EmptyState
            title="No disputes"
            description="A dispute the provider reports about a payment will appear here."
          />
        ) : (
          <DisputesTable disputes={page.data} />
        )}
      </Card>
      {page.nextCursor !== null && (
        <div style={{ marginTop: "var(--space-4)", display: "flex", justifyContent: "center" }}>
          <Button asChild variant="secondary" size="sm">
            <Link href={`/disputes?cursor=${encodeURIComponent(page.nextCursor)}`}>Load older</Link>
          </Button>
        </div>
      )}
    </>
  );
}
