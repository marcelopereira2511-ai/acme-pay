import Link from "next/link";
import { Button } from "../../../components/ui/Button";
import { Card } from "../../../components/ui/Card";
import { PageHeader } from "../../../components/ui/PageHeader";
import { getRecoveryCodeStatus, UnauthorizedError } from "../../../lib/api/client";
import { accountState } from "../../../lib/api/session";
import styles from "./account.module.css";
import { DeleteAccountDialog } from "./delete-account-dialog";

export const metadata = { title: "Account — Acme Pay" };

type Props = {
  searchParams: Promise<{ password?: string | string[] }>;
};

/**
 * What to say about the password change that has just ended here. Only the exact values
 * the action sets show anything; whatever else is in the address is ignored. Nothing is
 * claimed beyond what the provider was asked to do: another session that is open right
 * now keeps the access token it holds until it expires.
 */
function passwordNotice(value: string | string[] | undefined): string | undefined {
  switch (value) {
    case "changed":
      return "Your password was changed. Your other sessions were ended: they cannot be renewed, though one that is open right now may keep working until it expires.";
    case "changed_sessions_open":
      return "Your password was changed, but we could not end your other sessions.";
    default:
      return undefined;
  }
}

export default async function AccountPage({ searchParams }: Props) {
  const notice = passwordNotice((await searchParams).password);
  const state = await accountState();
  if (state.kind === "erased") {
    return <FinishDeleting />;
  }
  const count = state.me.memberships.length;
  const codes = await recoveryCodesLine();

  return (
    <>
      <PageHeader
        title="Account"
        description="What this dashboard keeps about you, and what you can do with it."
      />
      <div className={styles.stack}>
        {notice !== undefined && (
          <p className={styles.notice} role="status">
            {notice}
          </p>
        )}
        <PasswordCard />
        <RecoveryCodesCard line={codes} />

        <Card
          title="Your data"
          description="A copy of everything this service holds about you, as a JSON file."
        >
          <div className={styles.copy}>
            <p>
              You belong to {count} {count === 1 ? "merchant" : "merchants"}. The file lists your
              memberships, the terms you accepted, your consents, the actions you took, what was
              done to you and the refunds you asked for.
            </p>
            <p>
              Your email address and password are kept by the sign-in provider, not here, so they
              are not in the file.
            </p>
          </div>
          {/* No `download` attribute: when a code is needed the answer is a redirect
              to the code screen, which a download would save as a file instead of showing. */}
          <Button asChild variant="secondary" size="md">
            <a href="/account/export">Download my data</a>
          </Button>
          <p className={styles.note}>You will be asked for a code from your authenticator app.</p>
        </Card>

        <Card
          title="Delete your account"
          description="Ends your access and removes what links to you."
        >
          <div className={styles.copy}>
            <p>Deleting your account:</p>
            <ul className={styles.list}>
              <li>removes your sign-in and your memberships;</li>
              <li>keeps proof that you accepted the terms for three years, without your id;</li>
              <li>
                keeps payments, refunds and the audit log, which are the merchants' records, with an
                id that no longer leads to you.
              </li>
            </ul>
            <p>
              If you are the only owner of a merchant, hand the ownership over to another member
              first.
            </p>
          </div>
          <DeleteAccountDialog />
        </Card>
      </div>
    </>
  );
}

/**
 * One sentence about the recovery codes, or nothing when they could not be read: this page opens
 * for everyone with a session and must not break because one number could not be fetched.
 */
async function recoveryCodesLine(): Promise<string | undefined> {
  try {
    const status = await getRecoveryCodeStatus();
    if (status.remaining === 0) {
      return "You have no recovery codes. If you lose your authenticator app, you will not be able to get back in.";
    }
    return `You have ${status.remaining} recovery ${status.remaining === 1 ? "code" : "codes"} left.`;
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      throw error;
    }
    console.error("recovery codes could not be read:", error instanceof Error ? error.name : "?");
    return undefined;
  }
}

function RecoveryCodesCard({ line }: { line: string | undefined }) {
  return (
    <Card
      title="Recovery codes"
      description="How you get back in if you lose your authenticator app."
    >
      <div className={styles.copy}>
        <p>{line ?? "Your recovery codes could not be read right now."}</p>
      </div>
      <Button asChild variant="secondary" size="md">
        <Link href="/account/recovery-codes">Manage recovery codes</Link>
      </Button>
    </Card>
  );
}

function PasswordCard() {
  return (
    <Card title="Password" description="What you sign in with.">
      <div className={styles.copy}>
        <p>
          Choose a new password whenever you like, for example if you think someone else knows it.
          If you have forgotten it, use &ldquo;Forgot your password?&rdquo; on the sign-in page
          instead.
        </p>
      </div>
      <Button asChild variant="secondary" size="md">
        <Link href="/account/password">Change password</Link>
      </Button>
      <p className={styles.note}>You will be asked for a code from your authenticator app.</p>
    </Card>
  );
}

/**
 * An erasure that stopped half way: the data is gone, the sign-in is not. Every
 * other page leads here, and the way out is to ask again, which finishes it.
 */
function FinishDeleting() {
  return (
    <>
      <PageHeader
        title="Finish deleting your account"
        description="Your data was removed, but your sign-in could not be deleted yet."
      />
      <div className={styles.stack}>
        <Card title="One step left">
          <div className={styles.copy}>
            <p>
              Nothing of yours is left in the dashboard. Deleting your sign-in as well finishes the
              job, and asking again does no harm.
            </p>
          </div>
          <DeleteAccountDialog />
        </Card>
      </div>
    </>
  );
}
