import { AskBox } from "../../../components/ask/AskBox";
import { Announcer } from "../../../components/ui/Announcer";
import { PageHeader } from "../../../components/ui/PageHeader";
import { requireActive } from "../../../lib/api/session";

export const metadata = { title: "Support assistant — Acme Pay" };

export default async function SupportPage() {
  const { merchant } = await requireActive();
  return (
    <>
      <PageHeader
        title="Support assistant"
        description="Ask about a payment, a refund or a webhook of this merchant. An AI model answers by reading your payments as you, and can only read: it changes nothing. It may be wrong, and it hands a question to a person when it cannot settle it. Do not put personal details in a question."
      />
      <Announcer>
        <AskBox
          merchantId={merchant.merchant_id}
          kind="support"
          label="Your question"
          placeholder="Why did the payment for order 1001 fail?"
        />
      </Announcer>
    </>
  );
}
