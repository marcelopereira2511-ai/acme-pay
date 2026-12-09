import { notFound } from "next/navigation";
import { Card } from "../../../components/ui/Card";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { listWebhookEndpoints } from "../../../lib/api/client";
import { requireActive } from "../../../lib/api/session";
import { canManageEndpoints } from "../../../lib/webhook-endpoint-rules";
import { AddEndpointForm } from "./add-endpoint-form";
import { EndpointsStatus } from "./endpoints-status";
import { EndpointsTable } from "./endpoints-table";
import { SecretHolder } from "./secret-holder";

export const metadata = { title: "Webhook endpoints — Acme Pay" };

export default async function EndpointsPage() {
  const { merchant } = await requireActive();
  // The API refuses everyone else; the page does not pretend the screen exists for them.
  if (!canManageEndpoints(merchant.role)) {
    notFound();
  }
  const endpoints = await listWebhookEndpoints(merchant.merchant_id);

  return (
    <>
      <PageHeader
        title="Webhook endpoints"
        description="Addresses that receive this merchant's payment and refund events, as they happen. Each delivery is signed with the endpoint's secret (the Standard Webhooks scheme), so your server can check who sent it. A secret is shown once, when it is made or rotated; adding, changing, rotating and removing ask for a recent code from your authenticator app. Up to five endpoints."
      />
      <EndpointsStatus>
        <SecretHolder>
          <AddEndpointForm merchantId={merchant.merchant_id} count={endpoints.length} />
          <Card flush>
            {endpoints.length === 0 ? (
              <EmptyState
                title="No endpoints yet"
                description="Add an address to receive the payment and refund events of this merchant, signed."
              />
            ) : (
              <EndpointsTable endpoints={endpoints} merchantId={merchant.merchant_id} />
            )}
          </Card>
        </SecretHolder>
      </EndpointsStatus>
    </>
  );
}
