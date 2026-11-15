import type pg from "pg";

/**
 * Runs `work` inside one transaction and always returns the connection to the
 * pool. If the rollback itself fails the connection is destroyed, so a broken
 * session can never be handed to the next request.
 */
export async function withTransaction<Result>(
  pool: pg.Pool,
  work: (client: pg.PoolClient) => Promise<Result>,
): Promise<Result> {
  const client = await pool.connect();
  let releaseError: Error | undefined;
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      releaseError = rollbackError instanceof Error ? rollbackError : new Error("rollback failed");
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

/**
 * Tells row-level security who is asking. The third argument of set_config is
 * `is_local`: the value lasts until the end of the transaction, exactly like
 * SET LOCAL. A plain SET would stay on the pooled connection and leak this
 * user's scope into whichever request used the connection next.
 */
export async function setUserScope(client: pg.PoolClient, userId: string): Promise<void> {
  await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
}

export async function setMerchantScope(client: pg.PoolClient, merchantId: string): Promise<void> {
  await client.query("SELECT set_config('app.merchant_id', $1, true)", [merchantId]);
}
