import { Card } from "../../../../components/ui/Card";
import { PageHeader } from "../../../../components/ui/PageHeader";
import { getRecoveryCodeStatus, UnauthorizedError } from "../../../../lib/api/client";
import { accountState } from "../../../../lib/api/session";
import { RecoveryCodesPanel } from "./recovery-codes-panel";

export const metadata = { title: "Recovery codes — Acme Pay" };

type Props = { searchParams: Promise<{ setup?: string | string[] }> };

export default async function RecoveryCodesPage({ searchParams }: Props) {
  const welcome = (await searchParams).setup === "1";
  await accountState();
  let status: Awaited<ReturnType<typeof getRecoveryCodeStatus>> | undefined;
  try {
    status = await getRecoveryCodeStatus();
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      throw error;
    }
    // Said in the log, not on the page: a contract that drifted must not look like an outage.
    console.error("recovery codes could not be read:", error instanceof Error ? error.name : "?");
  }

  return (
    <>
      <PageHeader
        title="Recovery codes"
        description="How you get back in if you lose your authenticator app."
      />
      {status === undefined ? (
        <Card title="Not available right now">
          <p>Your recovery codes could not be read. Try again in a moment.</p>
        </Card>
      ) : (
        <Card title="Your recovery codes">
          <RecoveryCodesPanel
            remaining={status.remaining}
            createdAt={status.created_at}
            welcome={welcome}
          />
        </Card>
      )}
    </>
  );
}
