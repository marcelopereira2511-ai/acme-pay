import Link from "next/link";
import { Button } from "../../../components/ui/Button";
import { Card } from "../../../components/ui/Card";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { listNotifications } from "../../../lib/api/client";
import { requireActive } from "../../../lib/api/session";
import { MarkAllButton } from "./mark-read-buttons";
import { NotificationsStatus } from "./notifications-status";
import { NotificationsTable } from "./notifications-table";

export const metadata = { title: "Notifications — Acme Pay" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function NotificationsPage({ searchParams }: { searchParams: SearchParams }) {
  const { merchant } = await requireActive();
  const params = await searchParams;
  const cursor = typeof params.cursor === "string" ? params.cursor : undefined;
  const page = await listNotifications(merchant.merchant_id, cursor);
  const unread = page.data.filter((notification) => notification.read_at === null).length;

  return (
    <NotificationsStatus>
      <PageHeader
        title="Notifications"
        description="What needs your attention for this merchant: a payment to check, provider events or webhook deliveries that failed. Each is shown once until you read it, and kept for 90 days. An e-mail is queued for each, but no mail provider is set up yet, so none is sent: they are written to the service's log."
        actions={<MarkAllButton merchantId={merchant.merchant_id} unread={unread} />}
      />
      <Card flush>
        {page.data.length === 0 ? (
          <EmptyState
            title="Nothing to tell you"
            description="A payment that failed here and was paid at the provider, events set aside and deliveries that failed will appear here."
          />
        ) : (
          <NotificationsTable notifications={page.data} merchantId={merchant.merchant_id} />
        )}
      </Card>
      {page.nextCursor !== null && (
        <div style={{ marginTop: "var(--space-4)", display: "flex", justifyContent: "center" }}>
          <Button asChild variant="secondary" size="sm">
            <Link href={`/notifications?cursor=${encodeURIComponent(page.nextCursor)}`}>
              Load older
            </Link>
          </Button>
        </div>
      )}
    </NotificationsStatus>
  );
}
