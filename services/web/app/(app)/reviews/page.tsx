import { notFound } from "next/navigation";
import { Card } from "../../../components/ui/Card";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { listReviews } from "../../../lib/api/client";
import { requireActive } from "../../../lib/api/session";
import { canSeeReviews } from "../../../lib/review-rules";
import { ReviewsStatus } from "./reviews-status";
import { ReviewsTable } from "./reviews-table";

export const metadata = { title: "Review queue — Acme Pay" };

export default async function ReviewsPage() {
  const { merchant } = await requireActive();
  // The API refuses everyone else; the page does not pretend the screen exists for them.
  if (!canSeeReviews(merchant.role)) {
    notFound();
  }
  const reviews = await listReviews(merchant.merchant_id);

  return (
    <>
      <PageHeader
        title="Review queue"
        description="Payments that failed here and that the provider now says were paid. A failed payment is never reopened by the system: check the payment at the provider, deal with the money there, then acknowledge the finding with a note. An owner or an admin can acknowledge; once acknowledged it is no longer checked. Do not put personal details in a note."
      />
      <ReviewsStatus>
        <Card flush>
          {reviews.length === 0 ? (
            <EmptyState
              title="Nothing to review"
              description="A payment that failed here and that the provider says was paid will appear here."
            />
          ) : (
            <ReviewsTable
              reviews={reviews}
              merchantId={merchant.merchant_id}
              viewerRole={merchant.role}
            />
          )}
        </Card>
      </ReviewsStatus>
    </>
  );
}
