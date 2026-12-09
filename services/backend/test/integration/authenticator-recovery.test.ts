import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { hashRecoveryCode, RECOVERY_CODE_COUNT } from "../../src/auth/recovery-codes.ts";
import { createTestEnvironment, type TestEnvironment, type TestUser } from "./fixtures.ts";

// Recovery of the authenticator app (ADR 0036): codes made while the person still has the app,
// spent with a password typed just now to have the provider's second factor removed. The database
// holds its own copy of the rules (one use, one's own codes only), so some tests go around the API.

let env: TestEnvironment;
let bare: TestEnvironment;

beforeAll(async () => {
  env = await createTestEnvironment();
  bare = await createTestEnvironment({ withoutIdentityAdmin: true });
});

afterAll(async () => {
  await env.close();
  await bare.close();
});

const MINUTE_MS = 60_000;
const PERMISSION_DENIED = "42501";
const CODE_SHAPE = /^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/;

/** What a person has right after the code from the app: the second factor, a minute old. */
const steppedUp = (user: TestUser) =>
  user.headers({ aal: "aal2", totpAt: new Date(Date.now() - MINUTE_MS) });

async function makeCodes(user: TestUser, target: TestEnvironment = env) {
  const response = await target.app.inject({
    method: "POST",
    url: "/v1/me/recovery-codes",
    headers: await steppedUp(user),
  });
  return {
    status: response.statusCode,
    body: response.json(),
    codes: (response.json().data?.codes ?? []) as string[],
    cacheControl: response.headers["cache-control"],
  };
}

async function recover(
  user: TestUser,
  code: unknown,
  options: { target?: TestEnvironment; passwordAt?: Date | null } = {},
) {
  const target = options.target ?? env;
  const response = await target.app.inject({
    method: "POST",
    url: "/v1/me/authenticator-recovery",
    headers: await user.headers(
      options.passwordAt === undefined ? {} : { passwordAt: options.passwordAt },
    ),
    payload: { code } as Record<string, unknown>,
  });
  return {
    status: response.statusCode,
    body: response.statusCode === 204 ? undefined : response.json(),
  };
}

async function status(user: TestUser) {
  const response = await env.app.inject({
    method: "GET",
    url: "/v1/me/recovery-codes",
    headers: await user.headers(),
  });
  return { status: response.statusCode, body: response.json() };
}

async function rowsOf(userId: string) {
  const result = await env.admin.query<{ code_hash: string; used_at: Date | null }>(
    "SELECT code_hash, used_at FROM recovery_codes WHERE user_id = $1",
    [userId],
  );
  return result.rows;
}

async function auditOf(userId: string, action: string) {
  const result = await env.admin.query<{ merchant_id: string; target: string | null }>(
    "SELECT merchant_id, target FROM audit_log WHERE actor_user_id = $1 AND action = $2",
    [userId, action],
  );
  return result.rows;
}

/** A person with a merchant each, so audit entries have somewhere to go. */
async function personIn(merchants: number): Promise<TestUser> {
  const user = await env.createUser();
  for (let index = 0; index < merchants; index += 1) {
    await env.addMember(await env.createMerchant(), user, "analyst");
  }
  return user;
}

describe("making the codes", () => {
  test("gives ten codes, shown in groups, in a response nothing may keep", async () => {
    const me = await personIn(1);

    const made = await makeCodes(me);

    expect(made.status).toBe(201);
    expect(made.codes).toHaveLength(RECOVERY_CODE_COUNT);
    for (const code of made.codes) {
      expect(code).toMatch(CODE_SHAPE);
    }
    expect(made.cacheControl).toContain("no-store");
  });

  test("keeps only a hash of each, never the code", async () => {
    const me = await personIn(1);

    const made = await makeCodes(me);

    const rows = await rowsOf(me.id);
    expect(rows).toHaveLength(RECOVERY_CODE_COUNT);
    const stored = rows.map((row) => row.code_hash).sort();
    const expected = made.codes
      .map((code) => hashRecoveryCode(me.id, code.replaceAll("-", "")))
      .sort();
    expect(stored).toEqual(expected);
    expect(JSON.stringify(rows)).not.toContain(made.codes[0]?.replaceAll("-", ""));
  });

  test("needs the second factor, shown a few minutes ago at most", async () => {
    const me = await personIn(1);

    const single = await env.app.inject({
      method: "POST",
      url: "/v1/me/recovery-codes",
      headers: await me.headers(),
    });
    const old = await env.app.inject({
      method: "POST",
      url: "/v1/me/recovery-codes",
      headers: await me.headers({ aal: "aal2", totpAt: new Date(Date.now() - 10 * MINUTE_MS) }),
    });

    expect(single.statusCode).toBe(403);
    expect(old.statusCode).toBe(403);
    expect(old.json().error.code).toBe("step_up_required");
    expect(await rowsOf(me.id)).toHaveLength(0);
  });

  test("a second set replaces the first: the old codes stop working", async () => {
    const me = await personIn(1);
    const first = await makeCodes(me);
    const second = await makeCodes(me);

    const old = await recover(me, first.codes[0]);
    const fresh = await recover(me, second.codes[0]);

    expect(await rowsOf(me.id)).toHaveLength(0);
    expect(old.status).toBe(403);
    expect(fresh.status).toBe(204);
  });

  test("a body that names a person is refused", async () => {
    const me = await personIn(1);

    const response = await env.app.inject({
      method: "POST",
      url: "/v1/me/recovery-codes",
      headers: await steppedUp(me),
      payload: { user_id: randomUUID() },
    });

    expect(response.statusCode).toBe(400);
    expect(await rowsOf(me.id)).toHaveLength(0);
  });

  test("is written in the audit log of every merchant the person belongs to, and works for one with none", async () => {
    const [two, none] = [await personIn(2), await personIn(0)];

    await makeCodes(two);
    const alone = await makeCodes(none);

    const entries = await auditOf(two.id, "account.recovery_codes_created");
    expect(entries).toHaveLength(2);
    expect(new Set(entries.map((entry) => entry.merchant_id)).size).toBe(2);
    expect(alone.status).toBe(201);
  });

  test("says how many are left, and when they were made", async () => {
    const me = await personIn(1);
    const before = await status(me);

    await makeCodes(me);
    const after = await status(me);

    expect(before.body.data).toEqual({ remaining: 0, created_at: null });
    expect(after.body.data.remaining).toBe(RECOVERY_CODE_COUNT);
    expect(new Date(after.body.data.created_at).getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(JSON.stringify(after.body)).not.toMatch(/hash|ABCD/);
  });

  test("an erased account's token cannot make codes", async () => {
    const me = await personIn(0);
    await env.admin.query("INSERT INTO erased_accounts (user_id) VALUES ($1)", [me.id]);

    const made = await makeCodes(me);

    expect(made.status).toBe(401);
    expect(await rowsOf(me.id)).toHaveLength(0);
  });
});

describe("spending a code", () => {
  test("removes the person's authenticators at the provider, and then every code they had", async () => {
    const me = await personIn(1);
    const { codes } = await makeCodes(me);

    const result = await recover(me, codes[3]);

    expect(result.status).toBe(204);
    expect(env.identityAdmin.authenticatorsRemoved).toContain(me.id);
    expect(await rowsOf(me.id)).toHaveLength(0);
  });

  test("takes the code as it is typed: lower case, without the hyphens", async () => {
    const me = await personIn(1);
    const { codes } = await makeCodes(me);

    const result = await recover(me, (codes[0] ?? "").toLowerCase().replaceAll("-", " "));

    expect(result.status).toBe(204);
  });

  test("is written in the audit log of every merchant the person belongs to", async () => {
    const me = await personIn(2);
    const { codes } = await makeCodes(me);

    await recover(me, codes[0]);

    const entries = await auditOf(me.id, "account.authenticator_recovered");
    expect(entries).toHaveLength(2);
    expect(entries.every((entry) => entry.target === null)).toBe(true);
  });

  test("a code that was spent cannot be spent again", async () => {
    const me = await personIn(1);
    const { codes } = await makeCodes(me);
    await recover(me, codes[0]);
    const removedBefore = env.identityAdmin.authenticatorsRemoved.length;

    const again = await recover(me, codes[0]);

    expect(again.status).toBe(403);
    expect(again.body.error.code).toBe("recovery_code_invalid");
    expect(env.identityAdmin.authenticatorsRemoved).toHaveLength(removedBefore);
  });

  test.each([
    ["a code that was never made", "ABCD-EFGH-JKLM-NPQR"],
    ["text that is not a code", "not a code"],
    ["an empty code", ""],
  ])("%s is refused the same way, and nothing is touched", async (_label, typed) => {
    const me = await personIn(1);
    await makeCodes(me);
    const removedBefore = env.identityAdmin.authenticatorsRemoved.length;

    const result = await recover(me, typed);

    expect(result.status).toBe(403);
    expect(result.body.error.code).toBe("recovery_code_invalid");
    expect(await rowsOf(me.id)).toHaveLength(RECOVERY_CODE_COUNT);
    expect(env.identityAdmin.authenticatorsRemoved).toHaveLength(removedBefore);
  });

  test("another person's code is no code of mine", async () => {
    const [owner, thief] = [await personIn(1), await personIn(1)];
    const { codes } = await makeCodes(owner);

    const result = await recover(thief, codes[0]);

    expect(result.status).toBe(403);
    expect(env.identityAdmin.authenticatorsRemoved).not.toContain(thief.id);
    expect(await rowsOf(owner.id)).toHaveLength(RECOVERY_CODE_COUNT);
  });

  test.each([
    ["a password typed ten minutes ago", new Date(Date.now() - 10 * MINUTE_MS)],
    ["a session that began with a link", null],
  ])("is not done with %s, and the code stays unspent", async (_label, passwordAt) => {
    const me = await personIn(1);
    const { codes } = await makeCodes(me);

    const result = await recover(me, codes[0], { passwordAt });

    expect(result.status).toBe(403);
    expect(result.body.error.code).toBe("password_required");
    expect((await rowsOf(me.id)).filter((row) => row.used_at !== null)).toHaveLength(0);
    expect(env.identityAdmin.authenticatorsRemoved).not.toContain(me.id);
  });

  test("is refused where no admin key is set, and the code stays unspent", async () => {
    const me = await personIn(1);
    const { codes } = await makeCodes(me, bare);

    const result = await recover(me, codes[0], { target: bare });

    expect(result.status).toBe(503);
    expect(result.body.error.code).toBe("recovery_unavailable");
    expect((await rowsOf(me.id)).filter((row) => row.used_at !== null)).toHaveLength(0);
  });

  test("when the provider fails the code is not spent, and the person can try again", async () => {
    const me = await personIn(1);
    const { codes } = await makeCodes(me);
    env.identityAdmin.failNextRemoval(1);

    const failed = await recover(me, codes[0]);
    const rowsAfterFailure = await rowsOf(me.id);
    const retried = await recover(me, codes[0]);

    expect(failed.status).toBe(502);
    expect(failed.body.error.code).toBe("identity_provider_unavailable");
    expect(rowsAfterFailure).toHaveLength(RECOVERY_CODE_COUNT);
    expect(rowsAfterFailure.every((row) => row.used_at === null)).toBe(true);
    expect(retried.status).toBe(204);
  });

  test("a failed spend of one person does not touch another's", async () => {
    const [me, other] = [await personIn(1), await personIn(1)];
    await makeCodes(me);
    const theirs = await makeCodes(other);

    await recover(me, "ABCD-EFGH-JKLM-NPQR");

    expect(await rowsOf(other.id)).toHaveLength(RECOVERY_CODE_COUNT);
    expect((await recover(other, theirs.codes[0])).status).toBe(204);
  });

  describe("two at the same moment", () => {
    async function waitForTwoLockWaits(): Promise<void> {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        await env.admin.query("SELECT pg_stat_clear_snapshot()");
        const waiting = await env.admin.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE wait_event_type = 'Lock' AND datname = current_database()
             AND (query ILIKE '%recovery_codes%'
                  OR query ILIKE '%hashtextextended($1::text, 1)%')`,
        );
        if ((waiting.rowCount ?? 0) >= 2) {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error("the two requests never both waited for the code's row");
    }

    test("only one of them spends the code, and the provider is asked once", async () => {
      const me = await personIn(1);
      const { codes } = await makeCodes(me);
      const removedBefore = env.identityAdmin.authenticatorsRemoved.filter(
        (id) => id === me.id,
      ).length;
      // Holds the code's row, as a request in the middle of spending it would.
      await env.admin.query("BEGIN");
      await env.admin.query("SELECT 1 FROM recovery_codes WHERE user_id = $1 FOR UPDATE", [me.id]);

      const both = Promise.all([recover(me, codes[0]), recover(me, codes[0])]);
      try {
        await waitForTwoLockWaits();
      } finally {
        await env.admin.query("COMMIT");
      }
      const results = await both;

      expect(results.map((result) => result.status).sort()).toEqual([204, 403]);
      expect(env.identityAdmin.authenticatorsRemoved.filter((id) => id === me.id).length).toBe(
        removedBefore + 1,
      );
    });
  });
});

describe("spending and making at the same moment, which once could deadlock", () => {
  /** Holds the person's codes lock, as a request in the middle of its work would. */
  async function holdingTheLock<Result>(userId: string, work: () => Promise<Result>) {
    await env.admin.query("BEGIN");
    await env.admin.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 1))", [userId]);
    const pending = work();
    try {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        await env.admin.query("SELECT pg_stat_clear_snapshot()");
        const waiting = await env.admin.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE wait_event = 'advisory' AND datname = current_database()
             AND query ILIKE '%hashtextextended($1::text, 1)%'`,
        );
        if ((waiting.rowCount ?? 0) >= 2) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      await env.admin.query("COMMIT");
    }
    return pending;
  }

  test("two spends of two different codes of one person: one wins, the other is refused, none fails", async () => {
    const me = await personIn(1);
    const { codes } = await makeCodes(me);

    const results = await holdingTheLock(me.id, () =>
      Promise.all([recover(me, codes[0]), recover(me, codes[1])]),
    );

    expect(results.map((result) => result.status).sort()).toEqual([204, 403]);
  });

  test("a spend and a new set at the same time both finish, and never with a server error", async () => {
    const me = await personIn(1);
    const { codes } = await makeCodes(me);

    const [spent, made] = await holdingTheLock(me.id, () =>
      Promise.all([recover(me, codes[0]), makeCodes(me)]),
    );

    expect(made.status).toBe(201);
    expect([204, 403]).toContain(spent.status);
  });
});

describe("making two sets at the same moment", () => {
  test("leaves one set of ten, not two", async () => {
    const me = await personIn(0);
    // What the first of them holds from its first statement to its commit.
    await env.admin.query("BEGIN");
    await env.admin.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 1))", [me.id]);

    const both = Promise.all([makeCodes(me), makeCodes(me)]);
    try {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        await env.admin.query("SELECT pg_stat_clear_snapshot()");
        const waiting = await env.admin.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE wait_event = 'advisory' AND datname = current_database()
             AND query ILIKE '%pg_advisory_xact_lock(hashtextextended($1::text, 1))%'`,
        );
        if ((waiting.rowCount ?? 0) >= 2) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      await env.admin.query("COMMIT");
    }
    const results = await both;

    expect(results.map((result) => result.status)).toEqual([201, 201]);
    expect(await rowsOf(me.id)).toHaveLength(RECOVERY_CODE_COUNT);
  });
});

describe("the person's own data", () => {
  const fresh = () => ({ aal: "aal2" as const, totpAt: new Date() });

  test("the export lists when each code was made and spent, and never a code or a hash", async () => {
    const me = await personIn(1);
    const { codes } = await makeCodes(me);

    const response = await env.app.inject({
      method: "GET",
      url: "/v1/me/export",
      headers: await me.headers(fresh()),
    });

    const listed = response.json().data.recovery_codes as { created_at: string; used_at: null }[];
    expect(response.statusCode).toBe(200);
    expect(listed).toHaveLength(RECOVERY_CODE_COUNT);
    expect(listed.every((entry) => entry.used_at === null)).toBe(true);
    const text = response.body;
    expect(text).not.toContain((codes[0] ?? "").replaceAll("-", ""));
    for (const row of await rowsOf(me.id)) {
      expect(text).not.toContain(row.code_hash);
    }
  });

  test("the erasure removes them, and leaves everybody else's", async () => {
    const [gone, staying] = [await personIn(1), await personIn(1)];
    await makeCodes(gone);
    await makeCodes(staying);

    const response = await env.app.inject({
      method: "POST",
      url: "/v1/me/erasure",
      headers: await gone.headers(fresh()),
    });

    expect(response.statusCode).toBe(204);
    expect(await rowsOf(gone.id)).toHaveLength(0);
    expect(await rowsOf(staying.id)).toHaveLength(RECOVERY_CODE_COUNT);
  });
});

describe("the database's own rules, whatever code asks", () => {
  /** Runs as the API's database role, scoped to one person (and maybe a merchant), as a request is. */
  async function asApp<Result>(
    userId: string,
    work: (client: pg.PoolClient) => Promise<Result>,
    merchantId?: string,
  ): Promise<Result> {
    const client = await env.appPool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
      if (merchantId !== undefined) {
        await client.query("SELECT set_config('app.merchant_id', $1, true)", [merchantId]);
      }
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async function codeOf(work: () => Promise<unknown>): Promise<string> {
    try {
      await work();
      return "ok";
    } catch (error) {
      return (error as { code?: string }).code ?? "error";
    }
  }

  const hash = () => randomUUID().replaceAll("-", "").repeat(2);

  test("a person sees only their own codes, with or without a merchant selected", async () => {
    const [me, other] = [await personIn(1), await personIn(1)];
    await makeCodes(other);
    await makeCodes(me);
    const merchant = await env.admin.query<{ merchant_id: string }>(
      "SELECT merchant_id FROM memberships WHERE user_id = $1",
      [me.id],
    );

    const alone = await asApp(me.id, (client) =>
      client.query("SELECT user_id FROM recovery_codes"),
    );
    const inside = await asApp(
      me.id,
      (client) => client.query("SELECT user_id FROM recovery_codes"),
      merchant.rows[0]?.merchant_id,
    );

    expect(alone.rowCount).toBe(RECOVERY_CODE_COUNT);
    expect(inside.rowCount).toBe(RECOVERY_CODE_COUNT);
    expect(alone.rows.every((row) => row.user_id === me.id)).toBe(true);
  });

  test("a code cannot be written for someone else", async () => {
    const [me, other] = [await personIn(0), await personIn(0)];

    const code = await codeOf(() =>
      asApp(me.id, (client) =>
        client.query("INSERT INTO recovery_codes (user_id, code_hash) VALUES ($1, $2)", [
          other.id,
          hash(),
        ]),
      ),
    );

    expect(code).toBe(PERMISSION_DENIED);
    expect(await rowsOf(other.id)).toHaveLength(0);
  });

  test("only the hash and the owner can be written: not the date it was made, not the date it was spent on insert", async () => {
    const me = await personIn(0);

    const dated = await codeOf(() =>
      asApp(me.id, (client) =>
        client.query(
          "INSERT INTO recovery_codes (user_id, code_hash, created_at) VALUES ($1, $2, '1970-01-01')",
          [me.id, hash()],
        ),
      ),
    );

    expect(dated).toBe(PERMISSION_DENIED);
  });

  test("a hash that is not 64 hex characters is refused", async () => {
    const me = await personIn(0);

    const code = await codeOf(() =>
      asApp(me.id, (client) =>
        client.query("INSERT INTO recovery_codes (user_id, code_hash) VALUES ($1, 'plain-code')", [
          me.id,
        ]),
      ),
    );

    expect(code).toBe("23514");
  });

  test("a spent code can never be changed again: it no longer matches the policy at all", async () => {
    const me = await personIn(0);
    const { codes } = await makeCodes(me);
    const spentHash = hashRecoveryCode(me.id, (codes[0] ?? "").replaceAll("-", ""));
    const spent = await asApp(me.id, (client) =>
      client.query("UPDATE recovery_codes SET used_at = now() WHERE code_hash = $1", [spentHash]),
    );

    const again = await asApp(me.id, (client) =>
      client.query("UPDATE recovery_codes SET used_at = now() WHERE code_hash = $1", [spentHash]),
    );
    const undone = await asApp(me.id, (client) =>
      client.query("UPDATE recovery_codes SET used_at = NULL WHERE code_hash = $1", [spentHash]),
    );

    expect(spent.rowCount).toBe(1);
    expect(again.rowCount).toBe(0);
    expect(undone.rowCount).toBe(0);
    const rows = await rowsOf(me.id);
    expect(rows.find((row) => row.code_hash === spentHash)?.used_at).not.toBeNull();
  });

  test("an unspent code cannot be 'spent' as NULL, and the hash cannot be changed", async () => {
    const me = await personIn(0);
    await makeCodes(me);

    const stillNull = await codeOf(() =>
      asApp(me.id, (client) =>
        client.query("UPDATE recovery_codes SET used_at = NULL WHERE user_id = $1", [me.id]),
      ),
    );
    const rehash = await codeOf(() =>
      asApp(me.id, (client) =>
        client.query("UPDATE recovery_codes SET code_hash = $2 WHERE user_id = $1", [
          me.id,
          hash(),
        ]),
      ),
    );

    expect(stillNull).toBe(PERMISSION_DENIED);
    expect(rehash).toBe(PERMISSION_DENIED);
  });

  test("another person's codes cannot be spent or removed", async () => {
    const [me, other] = [await personIn(0), await personIn(0)];
    await makeCodes(other);

    const spent = await asApp(me.id, (client) =>
      client.query("UPDATE recovery_codes SET used_at = now() WHERE user_id = $1", [other.id]),
    );
    const removed = await asApp(me.id, (client) =>
      client.query("DELETE FROM recovery_codes WHERE user_id = $1", [other.id]),
    );

    expect(spent.rowCount).toBe(0);
    expect(removed.rowCount).toBe(0);
    expect(await rowsOf(other.id)).toHaveLength(RECOVERY_CODE_COUNT);
  });

  test("the worker's and the receiver's roles have no business with them", async () => {
    const result = await env.admin.query(
      `SELECT has_table_privilege('acme_system', 'recovery_codes', 'SELECT') AS system,
              has_table_privilege('acme_webhook', 'recovery_codes', 'SELECT') AS webhook,
              has_table_privilege('acme_reports', 'recovery_codes', 'SELECT') AS reports`,
    );

    expect(result.rows[0]).toEqual({ system: false, webhook: false, reports: false });
  });
});
