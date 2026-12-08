import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "../../../components/ui/Button";
import { Card } from "../../../components/ui/Card";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { listAudit } from "../../../lib/api/client";
import { requireActive } from "../../../lib/api/session";
import { canSeeAudit, parseAuditAction } from "../../../lib/audit";
import { AuditFilterForm } from "./audit-filter-form";
import { AuditTable } from "./audit-table";

export const metadata = { title: "Audit log — Acme Pay" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function olderHref(action: string | undefined, cursor: string): string {
  const params = new URLSearchParams();
  if (action !== undefined) {
    params.set("action", action);
  }
  params.set("cursor", cursor);
  return `/audit?${params.toString()}`;
}

export default async function AuditPage({ searchParams }: { searchParams: SearchParams }) {
  const { merchant } = await requireActive();
  // The API refuses everyone else; the page does not pretend the screen exists for them.
  if (!canSeeAudit(merchant.role)) {
    notFound();
  }
  const params = await searchParams;
  const action = parseAuditAction(params);
  const cursor = typeof params.cursor === "string" ? params.cursor : undefined;
  const page = await listAudit(merchant.merchant_id, { cursor, action });

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Who created this merchant, changed the team, requested a refund or erased an account. Entries are written with the change and never edited; people are shown by a pseudonymous id."
      />
      <AuditFilterForm action={action} />
      <Card flush>
        {page.data.length === 0 ? (
          <EmptyState
            title={action === undefined ? "No entries yet" : "No entries for this action"}
            description="Role changes, removals, refund requests, erasures and the creation of the merchant will appear here."
          />
        ) : (
          <AuditTable entries={page.data} />
        )}
      </Card>
      {page.nextCursor !== null && (
        <div style={{ marginTop: "var(--space-4)", display: "flex", justifyContent: "center" }}>
          <Button asChild variant="secondary" size="sm">
            <Link href={olderHref(action, page.nextCursor)}>Load older</Link>
          </Button>
        </div>
      )}
    </>
  );
}
