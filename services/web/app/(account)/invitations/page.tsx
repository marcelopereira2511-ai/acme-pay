import { redirect } from "next/navigation";
import { PageHeader } from "../../../components/ui/PageHeader";
import { listMyInvitations } from "../../../lib/api/client";
import { accountState } from "../../../lib/api/session";
import { MyInvitations } from "./my-invitations";

export const metadata = { title: "Invitations — Acme Pay" };

/**
 * The invitations made for the signed-in person. It asks only for a session, as the account
 * page does: the person it is for may have no merchant yet, which is why they are invited. The
 * terms come first, because the API will not add anyone to a merchant before they are accepted.
 */
export default async function InvitationsPage() {
  const state = await accountState();
  if (state.kind === "erased") {
    redirect("/account");
  }
  if (!state.me.terms.accepted) {
    redirect("/terms");
  }
  const invitations = await listMyInvitations();

  return (
    <>
      <PageHeader
        title="Invitations"
        description="Merchants that have invited you to join their team. Accepting one makes you a member in the role shown; you can decline instead. The merchant's name is chosen by whoever made it: check that you know who it is."
      />
      <MyInvitations invitations={invitations} />
    </>
  );
}
