import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "../../../../components/ui/Button";
import { Card } from "../../../../components/ui/Card";
import { EmptyState } from "../../../../components/ui/EmptyState";
import { ArrowLeftIcon } from "../../../../components/ui/icons";
import { PageHeader } from "../../../../components/ui/PageHeader";
import { StatusPill } from "../../../../components/ui/StatusPill";
import { listEndpointDeliveries, listWebhookEndpoints } from "../../../../lib/api/client";
import { requireActive } from "../../../../lib/api/session";
import { canManageEndpoints, hostOf } from "../../../../lib/webhook-endpoint-rules";
import styles from "../endpoints.module.css";
import { EndpointsStatus } from "../endpoints-status";
import { DeliveriesTable } from "./deliveries-table";
import { TestSendButton } from "./test-send-button";

type Params = Promise<{ id: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata() {
  return { title: "Endpoint history — Acme Pay" };
}

export default async function EndpointHistoryPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  const { merchant } = await requireActive();
  if (!canManageEndpoints(merchant.role)) {
    notFound();
  }
  const { id } = await params;
  const query = await searchParams;
  const cursor = typeof query.cursor === "string" ? query.cursor : undefined;
  const endpoints = await listWebhookEndpoints(merchant.merchant_id);
  const endpoint = endpoints.find((candidate) => candidate.id === id);
  if (endpoint === undefined) {
    notFound();
  }
  const page = await listEndpointDeliveries(merchant.merchant_id, endpoint.id, cursor);
  const host = hostOf(endpoint.url);

  return (
    <>
      <Link href="/endpoints" className={styles.back}>
        <ArrowLeftIcon width={14} height={14} />
        Webhook endpoints
      </Link>
      <EndpointsStatus>
        <PageHeader
          title={`Deliveries to ${host}`}
          description="What was sent to this endpoint and what came of it: the receiver's status and one word for a failure, never what it answered. A delivery that failed or was accepted can be sent again; a copy is made, with a new id, and the original stays as it was. Deliveries are kept 30 days."
          actions={
            <>
              <StatusPill
                status={endpoint.enabled ? "on" : "off"}
                tone={endpoint.enabled ? "positive" : "neutral"}
              />
              <TestSendButton
                merchantId={merchant.merchant_id}
                endpointId={endpoint.id}
                host={host}
              />
            </>
          }
        />
        <Card flush>
          {page.data.length === 0 ? (
            <EmptyState
              title="Nothing was sent yet"
              description="Deliveries appear here as events happen for this merchant. Send a test to see one now."
            />
          ) : (
            <DeliveriesTable
              deliveries={page.data}
              merchantId={merchant.merchant_id}
              endpointId={endpoint.id}
            />
          )}
        </Card>
        {page.nextCursor !== null && (
          <div style={{ marginTop: "var(--space-4)", display: "flex", justifyContent: "center" }}>
            <Button asChild variant="secondary" size="sm">
              <Link
                href={`/endpoints/${endpoint.id}?cursor=${encodeURIComponent(page.nextCursor)}`}
              >
                Load older
              </Link>
            </Button>
          </div>
        )}
      </EndpointsStatus>
    </>
  );
}
