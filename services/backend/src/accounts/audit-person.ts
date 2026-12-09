import type pg from "pg";
import { setMerchantScope } from "../db/tenant.ts";

/**
 * Writes one audit entry, as the person, in the log of each merchant they belong to. What happens
 * to a person's sign-in (their recovery codes made, their authenticator recovered) is not about one
 * merchant, but the log is kept per merchant, and a merchant's owners are entitled to see that a
 * member's second factor was reset. A person with no merchant leaves no entry: there is no log to
 * put it in. The merchant scope is left set to the last merchant, so this goes last in a transaction.
 */
export async function auditInEachMerchant(
  client: pg.PoolClient,
  userId: string,
  action: string,
  traceId: string,
): Promise<void> {
  const memberships = await client.query<{ merchant_id: string }>(
    "SELECT merchant_id FROM memberships WHERE user_id = $1 ORDER BY merchant_id",
    [userId],
  );
  for (const { merchant_id: merchantId } of memberships.rows) {
    await setMerchantScope(client, merchantId);
    await client.query(
      `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, detail, trace_id)
       VALUES ($1, $2, $3, NULL, '{}', $4)`,
      [merchantId, userId, action, traceId],
    );
  }
}
