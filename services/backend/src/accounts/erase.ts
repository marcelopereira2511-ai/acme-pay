import type pg from "pg";
import { setMerchantScope } from "../db/tenant.ts";
import { HttpError } from "../shared/errors.ts";

const HTTP_CONFLICT = 409;
const MAX_NAMES_IN_MESSAGE = 5;

export interface ErasureCounts {
  readonly memberships: number;
  readonly proofs: number;
}

interface SoleOwnership {
  readonly merchantId: string;
  readonly name: string;
}

/**
 * The merchants this person alone owns. Each merchant's owners are locked (the
 * merchants in id order, the owners in user id order) and read after the lock is
 * held, so two owners erasing themselves at the same moment queue instead of
 * both seeing the other and both going. The database's own trigger refuses the
 * same thing at the DELETE; this is here to name the merchants.
 */
async function soleOwnerships(client: pg.PoolClient, userId: string): Promise<SoleOwnership[]> {
  const owned = await client.query<{ merchant_id: string }>(
    `SELECT merchant_id FROM memberships
     WHERE user_id = $1 AND role = 'owner' ORDER BY merchant_id`,
    [userId],
  );
  const sole: SoleOwnership[] = [];
  for (const { merchant_id: merchantId } of owned.rows) {
    await setMerchantScope(client, merchantId);
    const owners = await client.query<{ user_id: string }>(
      `SELECT user_id FROM memberships
       WHERE merchant_id = $1 AND role = 'owner' ORDER BY user_id FOR UPDATE`,
      [merchantId],
    );
    if (owners.rows.every((row) => row.user_id === userId)) {
      const merchant = await client.query<{ name: string }>(
        "SELECT name FROM merchants WHERE id = $1",
        [merchantId],
      );
      sole.push({ merchantId, name: merchant.rows[0]?.name ?? merchantId });
    }
  }
  return sole;
}

function lastOwnerError(sole: readonly SoleOwnership[]): HttpError {
  const shown = sole.slice(0, MAX_NAMES_IN_MESSAGE).map((merchant) => merchant.name);
  const more = sole.length - shown.length;
  const names = more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
  return new HttpError(
    HTTP_CONFLICT,
    "last_owner",
    `You are the only owner of ${names}. Hand the ownership over to another member before deleting your account.`,
  );
}

/**
 * Erases what this service holds that links to one person (ADR 0017), inside the
 * caller's transaction and scoped to them: their memberships, the invitations
 * made for them, their terms acceptances and consents (which the database copies, unlinked, as it deletes
 * them), and a marker so a token that is still valid cannot write them back in.
 * Each merchant they belonged to is told, in its audit log, that a member left.
 *
 * Doing it twice does nothing the second time, which is what lets a call that
 * stopped before the identity provider was reached be repeated.
 */
export async function eraseAccountData(
  client: pg.PoolClient,
  userId: string,
  traceId: string,
): Promise<ErasureCounts> {
  const sole = await soleOwnerships(client, userId);
  if (sole.length > 0) {
    throw lastOwnerError(sole);
  }

  const memberships = await client.query<{ merchant_id: string }>(
    "SELECT merchant_id FROM memberships WHERE user_id = $1 ORDER BY merchant_id",
    [userId],
  );
  let left = 0;
  for (const { merchant_id: merchantId } of memberships.rows) {
    await setMerchantScope(client, merchantId);
    // Only what this statement removed is reported: a membership another request
    // of the same person removed first leaves nothing here to say.
    const removed = await client.query(
      "DELETE FROM memberships WHERE merchant_id = $1 AND user_id = $2 RETURNING merchant_id",
      [merchantId, userId],
    );
    if ((removed.rowCount ?? 0) > 0) {
      left += 1;
      await client.query(
        `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, detail, trace_id)
         VALUES ($1, $2, 'account.erased', NULL, '{}', $3)`,
        [merchantId, userId, traceId],
      );
    }
  }

  const acceptances = await client.query("DELETE FROM terms_acceptances WHERE user_id = $1", [
    userId,
  ]);
  const consents = await client.query("DELETE FROM consents WHERE user_id = $1", [userId]);
  // Invitations made for this person (ADR 0034): they name only the provider's id for the account.
  await client.query("DELETE FROM invitations WHERE invited_user_id = $1", [userId]);
  // Recovery codes (ADR 0036): hashes tied to the person's id, of no use without their account.
  await client.query("DELETE FROM recovery_codes WHERE user_id = $1", [userId]);
  await client.query(
    "INSERT INTO erased_accounts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING",
    [userId],
  );
  return {
    memberships: left,
    proofs: (acceptances.rowCount ?? 0) + (consents.rowCount ?? 0),
  };
}
