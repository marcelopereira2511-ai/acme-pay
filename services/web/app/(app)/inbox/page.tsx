import Link from "next/link";
import { Button } from "../../../components/ui/Button";
import { Card } from "../../../components/ui/Card";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { listInbox } from "../../../lib/api/client";
import { requireActive } from "../../../lib/api/session";
import { InboxStatus } from "./inbox-status";
import { InboxTable } from "./inbox-table";

export const metadata = { title: "Webhooks — Acme Pay" };

type SearchParams = Promise<{ cursor?: string }>;

export default async function InboxPage({ searchParams }: { searchParams: SearchParams }) {
  const { merchant } = await requireActive();
  const { cursor } = await searchParams;
  const page = await listInbox(merchant.merchant_id, cursor);

  return (
    <>
      <PageHeader
        title="Webhook inbox"
        description="Every provider notification that passed the signature check, and what the worker did with it. A repeat of one is counted, never processed twice. An owner or an admin can send a failed event back to the worker."
      />
      <InboxStatus>
        <Card flush>
          {page.data.length === 0 ? (
            <EmptyState
              title="No events yet"
              description="Signed provider notifications will appear here as they arrive."
            />
          ) : (
            <InboxTable
              events={page.data}
              merchantId={merchant.merchant_id}
              viewerRole={merchant.role}
            />
          )}
        </Card>
      </InboxStatus>
      {page.nextCursor !== null && (
        <div style={{ marginTop: "var(--space-4)", display: "flex", justifyContent: "center" }}>
          <Button asChild variant="secondary" size="sm">
            <Link href={`/inbox?cursor=${encodeURIComponent(page.nextCursor)}`}>Load older</Link>
          </Button>
        </div>
      )}
    </>
  );
}
