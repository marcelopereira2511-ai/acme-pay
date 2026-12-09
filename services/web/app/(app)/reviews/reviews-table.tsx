import Link from "next/link";
import { StatusPill } from "../../../components/ui/StatusPill";
import table from "../../../components/ui/table.module.css";
import type { Review, Role } from "../../../lib/api/types";
import { formatDateTime, formatMoney, formatRelative } from "../../../lib/format";
import { canAcknowledgeReview } from "../../../lib/review-rules";
import { AcknowledgeForm } from "./acknowledge-form";
import styles from "./reviews.module.css";
import { REVIEWS_TABLE_ID } from "./reviews-status";

const SHORT_ID_LENGTH = 8;

type Props = {
  reviews: readonly Review[];
  /** The merchant the page shows, and the role of the person looking at it. */
  merchantId: string;
  viewerRole: Role;
};

function NoteCell({
  review,
  merchantId,
  canAcknowledge,
}: {
  review: Review;
  merchantId: string;
  canAcknowledge: boolean;
}) {
  if (review.acknowledged_at !== null) {
    return <p className={styles.savedNote}>{review.note}</p>;
  }
  if (canAcknowledge) {
    return <AcknowledgeForm merchantId={merchantId} paymentId={review.payment_id} />;
  }
  return <span className={table.muted}>—</span>;
}

function When({ iso, now }: { iso: string; now: number }) {
  return (
    <time dateTime={iso} title={formatDateTime(iso)}>
      {formatRelative(iso, now)}
    </time>
  );
}

export function ReviewsTable({ reviews, merchantId, viewerRole }: Props) {
  const now = Date.now();
  const canAcknowledge = canAcknowledgeReview(viewerRole);
  return (
    // Focusable by script only: after an acknowledgement the row's form is gone and the focus lands here.
    <div className={table.scroll} id={REVIEWS_TABLE_ID} tabIndex={-1}>
      <table className={table.table} aria-label="Findings to review">
        <thead>
          <tr>
            <th>Payment</th>
            <th className={table.numeric}>Amount</th>
            <th>Status</th>
            <th className={table.numeric}>Found</th>
            <th className={table.numeric}>Last seen</th>
            <th>Note</th>
          </tr>
        </thead>
        <tbody>
          {reviews.map((review) => {
            const done = review.acknowledged_at !== null;
            return (
              <tr key={review.payment_id}>
                <td className={table.nowrap}>
                  <Link
                    href={`/payments/${review.payment_id}`}
                    className={`${table.rowLink} mono`}
                    aria-label={`Payment ${review.payment_id.slice(0, SHORT_ID_LENGTH)}`}
                  >
                    {review.payment_id.slice(0, SHORT_ID_LENGTH)}
                  </Link>
                </td>
                <td className={`${table.numeric} ${table.nowrap}`}>
                  {formatMoney(review.amount_minor, review.currency)}
                </td>
                <td>
                  <StatusPill
                    status={done ? "acknowledged" : "open"}
                    tone={done ? "neutral" : "pending"}
                  />
                </td>
                <td className={`${table.numeric} ${table.muted} ${table.nowrap}`}>
                  <When iso={review.found_at} now={now} />
                </td>
                <td className={`${table.numeric} ${table.muted} ${table.nowrap}`}>
                  <When iso={review.last_seen_at} now={now} />
                </td>
                <td>
                  <NoteCell
                    review={review}
                    merchantId={merchantId}
                    canAcknowledge={canAcknowledge}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
