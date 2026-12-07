import type pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  createTestEnvironment,
  STEP_UP_MAX_AGE_SECONDS,
  type TestEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";

const NOW = new Date();
const SECOND_MS = 1000;
const NOT_THE_LAST_OWNER = "23514";

function secondsAgo(seconds: number): Date {
  return new Date(NOW.getTime() - seconds * SECOND_MS);
}

let env: TestEnvironment;

/** Headers of a session whose second factor was verified a minute ago. */
function steppedUp(user: TestUser): Promise<{ authorization: string }> {
  return user.headers({ aal: "aal2", totpAt: secondsAgo(60) });
}

interface Shop {
  readonly merchant: TestMerchant;
  readonly owner: TestUser;
  readonly admin: TestUser;
  readonly developer: TestUser;
  readonly analyst: TestUser;
}

/** A merchant of its own for each test, so none depends on what another removed. */
async function createShop(options: { isDemo?: boolean } = {}): Promise<Shop> {
  const merchant = await env.createMerchant(options);
  const [owner, admin, developer, analyst] = [
    await env.createUser(),
    await env.createUser(),
    await env.createUser(),
    await env.createUser(),
  ];
  await env.addMember(merchant, owner, "owner");
  await env.addMember(merchant, admin, "admin");
  await env.addMember(merchant, developer, "developer");
  await env.addMember(merchant, analyst, "analyst");
  return { merchant, owner, admin, developer, analyst };
}

async function isMember(merchant: TestMerchant, user: TestUser): Promise<boolean> {
  const result = await env.admin.query(
    "SELECT 1 FROM memberships WHERE merchant_id = $1 AND user_id = $2",
    [merchant.id, user.id],
  );
  return result.rowCount === 1;
}

function remove(headers: { authorization: string }, user: TestUser, merchant?: TestMerchant) {
  return env.app.inject({
    method: "DELETE",
    url: `/v1/team/${user.id}`,
    headers: merchant === undefined ? headers : { ...headers, "x-merchant-id": merchant.id },
  });
}

/** Runs as the API's database role, scoped to one person, as a request is. */
async function asApp<Result>(
  userId: string,
  merchantId: string | undefined,
  work: (client: pg.PoolClient) => Promise<Result>,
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

beforeAll(async () => {
  env = await createTestEnvironment({ now: () => NOW });
});

afterAll(async () => {
  await env.close();
});

describe("removing a member: who may, and what is left behind", () => {
  test("an owner removes a member, and the audit log says who did what to whom", async () => {
    const shop = await createShop();

    const response = await remove(await steppedUp(shop.owner), shop.developer);

    const audit = await env.admin.query(
      "SELECT actor_user_id, action, target, detail, trace_id FROM audit_log WHERE merchant_id = $1 AND target = $2",
      [shop.merchant.id, shop.developer.id],
    );
    expect(response.statusCode).toBe(204);
    expect(await isMember(shop.merchant, shop.developer)).toBe(false);
    expect(audit.rows).toEqual([
      {
        actor_user_id: shop.owner.id,
        action: "team.member_removed",
        target: shop.developer.id,
        detail: { role: "developer" },
        trace_id: expect.stringMatching(/^req_/),
      },
    ]);
  });

  test("the person removed can no longer act for the merchant", async () => {
    const shop = await createShop();
    await remove(await steppedUp(shop.owner), shop.analyst);

    const response = await env.app.inject({
      method: "GET",
      url: "/v1/merchant",
      headers: { ...(await shop.analyst.headers()), "x-merchant-id": shop.merchant.id },
    });

    expect(response.statusCode).toBe(404);
  });

  test("an admin removes a developer, but not an owner", async () => {
    const shop = await createShop();

    const developer = await remove(await steppedUp(shop.admin), shop.developer);
    const owner = await remove(await steppedUp(shop.admin), shop.owner);

    expect(developer.statusCode).toBe(204);
    expect(owner.statusCode).toBe(403);
    expect(await isMember(shop.merchant, shop.owner)).toBe(true);
  });

  test("nobody removes themselves", async () => {
    const shop = await createShop();

    const response = await remove(await steppedUp(shop.owner), shop.owner);

    expect(response.statusCode).toBe(403);
    expect(await isMember(shop.merchant, shop.owner)).toBe(true);
  });

  test("a member without the right to manage the team cannot remove anyone, with a fresh code", async () => {
    const shop = await createShop();

    const response = await remove(await steppedUp(shop.developer), shop.analyst);

    expect(response.statusCode).toBe(403);
    expect(await isMember(shop.merchant, shop.analyst)).toBe(true);
  });

  test("a single-factor session is refused, and so is one verified too long ago", async () => {
    const shop = await createShop();

    const single = await remove(await shop.owner.headers({ aal: "aal1" }), shop.developer);
    const stale = await remove(
      await shop.owner.headers({
        aal: "aal2",
        totpAt: secondsAgo(STEP_UP_MAX_AGE_SECONDS + 60),
      }),
      shop.developer,
    );

    expect(single.statusCode).toBe(403);
    expect(single.json().error.code).toBe("step_up_required");
    expect(stale.statusCode).toBe(403);
    expect(stale.json().error.code).toBe("step_up_required");
    expect(await isMember(shop.merchant, shop.developer)).toBe(true);
  });

  test("a member of another merchant is not found, and keeps their place there", async () => {
    const shop = await createShop();
    const other = await createShop();

    const response = await remove(await steppedUp(shop.owner), other.developer);

    expect(response.statusCode).toBe(404);
    expect(await isMember(other.merchant, other.developer)).toBe(true);
  });

  test("the demo merchant's team cannot be changed, even by its owner", async () => {
    const demo = await createShop({ isDemo: true });

    const response = await remove(await steppedUp(demo.owner), demo.developer);

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("demo_read_only");
    expect(await isMember(demo.merchant, demo.developer)).toBe(true);
  });

  test("an address that is not a person's id is a validation error", async () => {
    const shop = await createShop();

    const response = await env.app.inject({
      method: "DELETE",
      url: "/v1/team/not-an-id",
      headers: await steppedUp(shop.owner),
    });

    expect(response.statusCode).toBe(400);
  });

  test("an owner removes another owner, and the merchant keeps one", async () => {
    const shop = await createShop();
    const second = await env.createUser();
    await env.addMember(shop.merchant, second, "owner");

    const response = await remove(await steppedUp(shop.owner), second);

    expect(response.statusCode).toBe(204);
    expect(await isMember(shop.merchant, shop.owner)).toBe(true);
  });
});

describe("removing a member: two at the same moment", () => {
  const ROUNDS = 8;

  test("two owners removing each other never leave the merchant without an owner", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const merchant = await env.createMerchant();
      const first = await env.createUser();
      const second = await env.createUser();
      await env.addMember(merchant, first, "owner");
      await env.addMember(merchant, second, "owner");

      const responses = await Promise.all([
        remove(await steppedUp(first), second),
        remove(await steppedUp(second), first),
      ]);

      const owners = await env.admin.query(
        "SELECT count(*)::int AS count FROM memberships WHERE merchant_id = $1 AND role = 'owner'",
        [merchant.id],
      );
      // One went through; the other found it had been removed, and was refused.
      expect(responses.map((response) => response.statusCode).toSorted()).toEqual([204, 403]);
      expect(owners.rows[0].count).toBe(1);
    }
  });
});

describe("what the API's database role may delete from memberships", () => {
  test("with a merchant selected, any membership of that merchant and no other", async () => {
    const shop = await createShop();
    const other = await createShop();

    const own = await asApp(shop.owner.id, shop.merchant.id, (client) =>
      client.query("DELETE FROM memberships WHERE merchant_id = $1 AND user_id = $2", [
        shop.merchant.id,
        shop.analyst.id,
      ]),
    );
    const elsewhere = await asApp(shop.owner.id, shop.merchant.id, (client) =>
      client.query("DELETE FROM memberships WHERE merchant_id = $1 AND user_id = $2", [
        other.merchant.id,
        other.analyst.id,
      ]),
    );

    expect(own.rowCount).toBe(1);
    expect(elsewhere.rowCount).toBe(0);
    expect(await isMember(other.merchant, other.analyst)).toBe(true);
  });

  test("with no merchant selected, only the person's own", async () => {
    const shop = await createShop();

    const others = await asApp(shop.owner.id, undefined, (client) =>
      client.query("DELETE FROM memberships WHERE merchant_id = $1 AND user_id = $2", [
        shop.merchant.id,
        shop.developer.id,
      ]),
    );

    expect(others.rowCount).toBe(0);
    expect(await isMember(shop.merchant, shop.developer)).toBe(true);
  });

  test("the last owner still cannot be deleted, by any route", async () => {
    const shop = await createShop();

    // Through this policy the actor is an owner and so is not the last one; the one way
    // left to take the last owner out is their own row, which the trigger refuses.
    const failure = await asApp(shop.owner.id, shop.merchant.id, (client) =>
      client.query("DELETE FROM memberships WHERE merchant_id = $1 AND user_id = $2", [
        shop.merchant.id,
        shop.owner.id,
      ]),
    ).catch((error: { code?: string }) => error);

    expect(failure).toMatchObject({ code: NOT_THE_LAST_OWNER });
    expect(await isMember(shop.merchant, shop.owner)).toBe(true);
  });
});

describe("what the API's database role may delete when it names nobody", () => {
  // The failure these guard against is a statement that forgets its WHERE clause: an
  // erasure selects each merchant while it works, so what the database allows for a
  // selected merchant is what such a mistake could reach.
  const blanketDelete = (client: pg.PoolClient) => client.query("DELETE FROM memberships");

  test("a developer's statement removes only the developer's own row", async () => {
    const shop = await createShop();

    const result = await asApp(shop.developer.id, shop.merchant.id, blanketDelete);

    expect(result.rowCount).toBe(1);
    expect(await isMember(shop.merchant, shop.developer)).toBe(false);
    for (const other of [shop.owner, shop.admin, shop.analyst]) {
      expect(await isMember(shop.merchant, other)).toBe(true);
    }
  });

  test("an admin's statement removes members who are not owners, and never an owner", async () => {
    const shop = await createShop();

    const result = await asApp(shop.admin.id, shop.merchant.id, blanketDelete);

    expect(result.rowCount).toBe(3);
    expect(await isMember(shop.merchant, shop.owner)).toBe(true);
  });

  test("an owner's statement is refused whole by the last-owner rule, and removes nothing", async () => {
    const shop = await createShop();

    const failure = await asApp(shop.owner.id, shop.merchant.id, blanketDelete).catch(
      (error: { code?: string }) => error,
    );

    expect(failure).toMatchObject({ code: NOT_THE_LAST_OWNER });
    for (const member of [shop.owner, shop.admin, shop.developer, shop.analyst]) {
      expect(await isMember(shop.merchant, member)).toBe(true);
    }
  });

  test.each([
    ["an analyst naming a developer", "analyst", "developer"],
    ["a developer naming an analyst", "developer", "analyst"],
    ["an admin naming an owner", "admin", "owner"],
  ] as const)("%s removes nothing", async (_label, actorKey, targetKey) => {
    const shop = await createShop();

    const result = await asApp(shop[actorKey].id, shop.merchant.id, (client) =>
      client.query("DELETE FROM memberships WHERE merchant_id = $1 AND user_id = $2", [
        shop.merchant.id,
        shop[targetKey].id,
      ]),
    );

    expect(result.rowCount).toBe(0);
    expect(await isMember(shop.merchant, shop[targetKey])).toBe(true);
  });

  test("a person can still leave, which is not what this policy is for", async () => {
    const shop = await createShop();

    const result = await asApp(shop.analyst.id, shop.merchant.id, (client) =>
      client.query("DELETE FROM memberships WHERE user_id = $1", [shop.analyst.id]),
    );

    expect(result.rowCount).toBe(1);
  });
});

describe("removing a member: what must stand or fall together", () => {
  test("the removal and its audit entry are one transaction: with the entry refused, nobody is removed", async () => {
    const shop = await createShop();
    await env.admin.query(`CREATE FUNCTION refuse_removal_audit() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit refused'; END $$`);
    await env.admin.query(`CREATE TRIGGER refuse_removal_audit BEFORE INSERT ON audit_log
      FOR EACH ROW WHEN (NEW.action = 'team.member_removed') EXECUTE FUNCTION refuse_removal_audit()`);

    try {
      const response = await remove(await steppedUp(shop.owner), shop.analyst);

      expect(response.statusCode).toBe(500);
      expect(await isMember(shop.merchant, shop.analyst)).toBe(true);
    } finally {
      await env.admin.query("DROP TRIGGER refuse_removal_audit ON audit_log");
      await env.admin.query("DROP FUNCTION refuse_removal_audit()");
    }
  });

  test("a delete the database refuses is not reported as done, and is not audited", async () => {
    const shop = await createShop();
    const policy = await env.admin.query(
      `SELECT pg_get_expr(polqual, polrelid) AS expression FROM pg_policy
       WHERE polname = 'memberships_delete_in_merchant'`,
    );
    const original: string = policy.rows[0].expression;
    await env.admin.query(
      "ALTER POLICY memberships_delete_in_merchant ON memberships USING (false)",
    );

    try {
      const response = await remove(await steppedUp(shop.owner), shop.analyst);
      const audit = await env.admin.query(
        "SELECT 1 FROM audit_log WHERE merchant_id = $1 AND action = 'team.member_removed'",
        [shop.merchant.id],
      );

      expect(response.statusCode).toBe(403);
      expect(audit.rowCount).toBe(0);
      expect(await isMember(shop.merchant, shop.analyst)).toBe(true);
    } finally {
      await env.admin.query(
        `ALTER POLICY memberships_delete_in_merchant ON memberships USING (${original})`,
      );
    }
  });
});

describe("removing a member: the roles that count are the ones found when the lock is held", () => {
  /** Waits until some statement is held up by a lock, which is what a request that arrives early looks like. */
  async function waitForALockWait(): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const waiting = await env.admin.query(
        "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()",
      );
      if ((waiting.rowCount ?? 0) > 0) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("no request ever waited for the lock");
  }

  test("an admin who is demoted while the request waits is refused, and nobody is removed", async () => {
    const shop = await createShop();
    // The demotion is made and not yet committed: the admin's request reads its role as
    // admin, passes the first check, and then waits for the row.
    await env.admin.query("BEGIN");
    await env.admin.query(
      "UPDATE memberships SET role = 'developer' WHERE merchant_id = $1 AND user_id = $2",
      [shop.merchant.id, shop.admin.id],
    );
    try {
      const pending = remove(await steppedUp(shop.admin), shop.analyst);
      await waitForALockWait();
      await env.admin.query("COMMIT");

      const response = await pending;

      expect(response.statusCode).toBe(403);
      expect(await isMember(shop.merchant, shop.analyst)).toBe(true);
    } finally {
      await env.admin.query("ROLLBACK").catch(() => undefined);
    }
  });
});

describe("removing a member: three owners at the same moment", () => {
  const ROUNDS = 10;

  test("requests that lock the owners in different orders queue, and never deadlock", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const merchant = await env.createMerchant();
      const people = [await env.createUser(), await env.createUser(), await env.createUser()];
      const [low, middle, high] = people.toSorted((a, b) => a.id.localeCompare(b.id)) as [
        TestUser,
        TestUser,
        TestUser,
      ];
      for (const person of people) {
        await env.addMember(merchant, person, "owner");
      }

      // The lowest removes the middle one while the middle one removes the highest: the
      // second would ask for a lock below one it already holds if owners were locked late.
      const responses = await Promise.all([
        remove(await steppedUp(low), middle),
        remove(await steppedUp(middle), high),
        remove(await steppedUp(high), low),
      ]);

      const owners = await env.admin.query(
        "SELECT count(*)::int AS count FROM memberships WHERE merchant_id = $1 AND role = 'owner'",
        [merchant.id],
      );
      for (const response of responses) {
        expect([204, 403]).toContain(response.statusCode);
      }
      expect(owners.rows[0].count).toBeGreaterThanOrEqual(1);
    }
  });
});
