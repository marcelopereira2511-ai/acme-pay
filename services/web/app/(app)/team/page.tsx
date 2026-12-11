import { Card } from "../../../components/ui/Card";
import { EmptyState } from "../../../components/ui/EmptyState";
import { PageHeader } from "../../../components/ui/PageHeader";
import { listInvitations, listTeam } from "../../../lib/api/client";
import { requireActive } from "../../../lib/api/session";
import { ROLES } from "../../../lib/api/types";
import { assignableRoles, canManageTeam } from "../../../lib/team-rules";
import { InviteForm } from "./invite-form";
import { PendingInvitations } from "./pending-invitations";
import styles from "./team.module.css";
import { TeamStatus } from "./team-status";
import { TeamTable } from "./team-table";

export const metadata = { title: "Team — Acme Pay" };

export default async function TeamPage() {
  const { merchant, me } = await requireActive();
  const canManage = canManageTeam(merchant.role, merchant.is_demo);
  // Only those who may invite are shown what is pending: the API would refuse the others. A
  // failure to read them must not take the team's table with it.
  const [page, invitations] = await Promise.all([
    listTeam(merchant.merchant_id),
    canManage ? listInvitations(merchant.merchant_id).catch(() => undefined) : Promise.resolve([]),
  ]);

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
        {canManage && (
          <>
            <h2 className={styles.sectionTitle}>Invite someone</h2>
            <Card>
              {me.invitations_enabled ? (
                <InviteForm
                  merchantId={merchant.merchant_id}
                  roles={assignableRoles(merchant.role, ROLES)}
                />
              ) : (
                <p className={styles.sectionNote}>
                  Invitations are turned off in this deployment, so nobody can be invited from here.
                </p>
              )}
            </Card>
            <h2 className={styles.sectionTitle}>Pending invitations</h2>
            <Card flush>
              <PendingInvitations merchantId={merchant.merchant_id} invitations={invitations} />
            </Card>
          </>
        )}
      </TeamStatus>
    </>
  );
}
