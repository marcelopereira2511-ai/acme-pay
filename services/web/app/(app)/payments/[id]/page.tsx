import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "../../../../components/ui/Button";
import { Card } from "../../../../components/ui/Card";
import { CopyId } from "../../../../components/ui/CopyId";
import { EmptyState } from "../../../../components/ui/EmptyState";
import { ArrowLeftIcon, ExternalIcon } from "../../../../components/ui/icons";
import { Money } from "../../../../components/ui/Money";
import { StatusPill } from "../../../../components/ui/StatusPill";
import { getPaymentDetail } from "../../../../lib/api/client";
import { requireActive } from "../../../../lib/api/session";
import { canOpenCheckout } from "../../../../lib/checkout";
import { formatDateTime, formatMoney, paymentTone } from "../../../../lib/format";
import { amountInputValue } from "../../../../lib/money-input";
import { canRefund, refundableMinor } from "../../../../lib/refund";
import { LedgerTable } from "./ledger-table";
import styles from "./payment-detail.module.css";
import { PaymentTimeline } from "./payment-timeline";
import { RefundDialog } from "./refund-dialog";
import { RefundsTable } from "./refunds-table";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }) {
  const { id } = await params;
  return { title: `Payment ${id.slice(0, 8)} — Acme Pay` };
}

/** Only web addresses may be shown as a link, never javascript: or data:. */
function safeHttpUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? url : undefined;
  } catch {
    return undefined;
  }
}

export default async function PaymentDetailPage({ params }: { params: Params }) {
  const { merchant } = await requireActive();
  const { id } = await params;
  const payment = await getPaymentDetail(merchant.merchant_id, id);
  if (payment === undefined) {
    notFound();
  }

  // Nothing has been received until a payment is paid, so net is only money
  // once it is; for every other status it would misreport the full amount.
  const net = payment.status === "paid" ? payment.amount_minor - payment.refunded_minor : null;
  const checkoutUrl =
    payment.checkout_url !== null && canOpenCheckout(payment.status)
      ? safeHttpUrl(payment.checkout_url)
      : undefined;

  // The button is for people the API would let refund; the API still decides.
  const refundable = refundableMinor(payment);
  const showRefund = canRefund(merchant.role) && refundable > 0;

  return (
    <>
      <Link href="/payments" className={styles.back}>
        <ArrowLeftIcon width={14} height={14} />
        Payments
      </Link>

      <div className={styles.head}>
        <div>
          <div className={styles.idRow}>
            <CopyId value={payment.id} />
            <StatusPill status={payment.status} tone={paymentTone(payment.status)} />
          </div>
          <h1 className={styles.amount}>
            <span className="sr-only">Payment, </span>
            <Money amountMinor={payment.amount_minor} currency={payment.currency} />
          </h1>
          <p className={styles.desc}>{payment.description}</p>
        </div>
        <div className={styles.actions}>
          {showRefund && (
            <RefundDialog
              paymentId={payment.id}
              currency={payment.currency}
              leftToRefund={formatMoney(refundable, payment.currency)}
              startingAmount={amountInputValue(refundable, payment.currency)}
              idempotencyKey={crypto.randomUUID()}
            />
          )}
          {checkoutUrl !== undefined && (
            <Button asChild variant="secondary" size="sm">
              <a href={checkoutUrl} target="_blank" rel="noopener noreferrer">
                Open checkout
                <ExternalIcon width={14} height={14} />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            </Button>
          )}
        </div>
      </div>

      <dl className={styles.facts}>
        <div className={styles.fact}>
          <dt className={styles.factLabel}>Created</dt>
          <dd className={styles.factValue}>{formatDateTime(payment.created_at)}</dd>
        </div>
        <div className={styles.fact}>
          <dt className={styles.factLabel}>Last updated</dt>
          <dd className={styles.factValue}>{formatDateTime(payment.updated_at)}</dd>
        </div>
        <div className={styles.fact}>
          <dt className={styles.factLabel}>Provider session</dt>
          <dd className={styles.factValue}>
            {payment.provider_payment_id !== null ? (
              <CopyId value={payment.provider_payment_id} truncate={12} />
            ) : (
              <span className={styles.factLabel}>Not created</span>
            )}
          </dd>
        </div>
        <div className={styles.fact}>
          <dt className={styles.factLabel}>Refunded</dt>
          <dd className={styles.factValue}>
            <Money
              amountMinor={payment.refunded_minor}
              currency={payment.currency}
              muted={payment.refunded_minor === 0}
            />
          </dd>
        </div>
        <div className={styles.fact}>
          <dt className={styles.factLabel}>Net</dt>
          <dd className={styles.factValue}>
            {net === null ? (
              <span className={styles.factLabel}>—</span>
            ) : (
              <Money amountMinor={net} currency={payment.currency} />
            )}
          </dd>
        </div>
      </dl>

      <div className={styles.columns}>
        <div className={styles.stack}>
          <Card title="Ledger" description="Double-entry, insert-only." flush>
            {payment.ledger_entries.length === 0 ? (
              <EmptyState
                title="Nothing booked"
                description="The ledger records a payment only once it is paid."
              />
            ) : (
              <LedgerTable entries={payment.ledger_entries} />
            )}
          </Card>

          <Card title="Refunds" flush>
            {payment.refunds.length === 0 ? (
              <EmptyState title="No refunds" description="This payment has not been refunded." />
            ) : (
              <RefundsTable refunds={payment.refunds} />
            )}
          </Card>
        </div>

        <Card title="Timeline" description="Every status change, in order.">
          <PaymentTimeline events={payment.events} />
        </Card>
      </div>
    </>
  );
}
