import Link from "next/link";
import { notFound } from "next/navigation";
import { Announcer } from "../../../components/ui/Announcer";
import { Button } from "../../../components/ui/Button";
import { Card } from "../../../components/ui/Card";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { getBalance, listPayouts } from "../../../lib/api/client";
import { requireActive } from "../../../lib/api/session";
import { canPayOut, canSeeBalance } from "../../../lib/balance-rules";
import styles from "./balance.module.css";
import { BalanceFigures } from "./balance-figures";
import { PayoutDialog } from "./payout-dialog";
import { PayoutsTable } from "./payouts-table";

export const metadata = { title: "Balance — Acme Pay" };

export default async function BalancePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { merchant } = await requireActive();
  // The API refuses everyone else; the page does not pretend the screen exists for them.
  if (!canSeeBalance(merchant.role)) {
    notFound();
  }
  const params = await searchParams;
  // A cursor that is not a single value is somebody's edit of the address: the first page.
  const cursor = typeof params.cursor === "string" ? params.cursor : undefined;
  const [balance, payouts] = await Promise.all([
    getBalance(merchant.merchant_id),
    listPayouts(merchant.merchant_id, cursor),
  ]);

  return (
    <Announcer>
      <PageHeader
        title="Balance"
        description="What this merchant is owed, read from the ledger. Payouts are simulated: nothing is paid anywhere, the ledger and the balance move as they would."
        actions={
          canPayOut(merchant.role) ? (
            <PayoutDialog merchantId={merchant.merchant_id} idempotencyKey={crypto.randomUUID()} />
          ) : undefined
        }
      />
      <Card>
        <BalanceFigures balance={balance} />
      </Card>
      <div className={styles.section}>
        <Card title="Payouts" description="Simulated payouts, newest first." flush>
          {payouts.data.length === 0 ? (
            <EmptyState
              title="No payouts yet"
              description="A payout of part of the balance will appear here."
            />
          ) : (
            <PayoutsTable payouts={payouts.data} />
          )}
        </Card>
        {payouts.nextCursor !== null && (
          <div style={{ marginTop: "var(--space-4)", display: "flex", justifyContent: "center" }}>
            <Button asChild variant="secondary" size="sm">
              <Link href={`/balance?cursor=${encodeURIComponent(payouts.nextCursor)}`}>
                Load older
              </Link>
            </Button>
          </div>
        )}
      </div>
    </Announcer>
  );
}
