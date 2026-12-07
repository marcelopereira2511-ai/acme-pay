import { Card } from "../../../components/ui/Card";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { listTeam } from "../../../lib/api/client";
import { requireActive } from "../../../lib/api/session";
import { TeamStatus } from "./team-status";
import { TeamTable } from "./team-table";

export const metadata = { title: "Team — Acme Pay" };

export default async function TeamPage() {
  const { merchant, me } = await requireActive();
  const page = await listTeam(merchant.merchant_id);

  return (
    <>
      <PageHeader
        title="Team"
        description="Who can act for this merchant, and in which role. Members are identified by a pseudonymous id; no names or emails are stored."
      />
      <TeamStatus>
        <Card flush>
          {page.data.length === 0 ? (
            <EmptyState title="No members" description="This merchant has no members yet." />
          ) : (
            <TeamTable
              merchantId={merchant.merchant_id}
              members={page.data}
              currentUserId={me.user_id}
              actorRole={merchant.role}
              isDemo={merchant.is_demo}
            />
          )}
        </Card>
      </TeamStatus>
    </>
  );
}
