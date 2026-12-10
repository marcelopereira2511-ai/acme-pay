import { AskBox } from "../../../components/ask/AskBox";
import { Announcer } from "../../../components/ui/Announcer";
import { PageHeader } from "../../../components/ui/PageHeader";
import { requireActive } from "../../../lib/api/session";

export const metadata = { title: "Ask the data — Acme Pay" };

export default async function ReportsPage() {
  const { merchant } = await requireActive();
  return (
    <>
      <PageHeader
        title="Ask the data"
        description="Ask a question about this merchant's payments, refunds and ledger in words. An AI model proposes a query; the system checks it against an allow-list and runs it read-only on this merchant's data, up to 200 rows, and shows you the query so you can check it. It may be wrong. Do not put personal details in a question."
      />
      <Announcer>
        <AskBox
          merchantId={merchant.merchant_id}
          kind="reports"
          label="Your question"
          placeholder="How much did we take each day last week?"
        />
      </Announcer>
    </>
  );
}
