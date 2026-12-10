import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { EXPORT_LIST_LIMIT } from "../../src/accounts/export.ts";
import { CURRENT_TERMS_VERSION } from "../../src/api/legal.ts";
import type { Role } from "../../src/auth/roles.ts";
import {
  createEventsEnvironment,
  type EventsEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";
import { createPaidPayment, ledgerSum, requestRefund } from "./flows.ts";

// Data-subject rights (ADR 0017): a person can take a copy of what is held
// about them, and can have it erased. The database has its own copy of the
// rules that matter, so some of these tests go around the API on purpose.

let env: EventsEnvironment;

beforeAll(async () => {
  env = await createEventsEnvironment();
});
afterAll(async () => {
  await env.close();
});

const PERMISSION_DENIED = "42501";
const CHECK_VIOLATION = "23514";

// A new timestamp each call: a token minted at the top of a long file would be
// too old for the step-up rule by the time a late test used it.
const freshSecondFactor = () => ({ aal: "aal2" as const, totpAt: new Date() });

async function exportOf(user: TestUser) {
  return env.app.inject({
    method: "GET",
    url: "/v1/me/export",
    headers: await user.headers(freshSecondFactor()),
  });
}

async function erase(user: TestUser, options: { recentSecondFactor?: boolean } = {}) {
  const { recentSecondFactor = true } = options;
  return env.app.inject({
    method: "POST",
    url: "/v1/me/erasure",
    headers: await user.headers(recentSecondFactor ? freshSecondFactor() : {}),
  });
}

async function person(memberships: readonly [TestMerchant, Role][]): Promise<TestUser> {
  const user = await env.createUser();
  for (const [merchant, role] of memberships) {
    await env.addMember(merchant, user, role);
  }
  return user;
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const result = await env.admin.query<{ n: string }>(
    `SELECT count(*) AS n FROM (${sql}) q`,
    params,
  );
  return Number(result.rows[0]?.n);
}

const membershipsOf = (userId: string) =>
  count("SELECT 1 FROM memberships WHERE user_id = $1", [userId]);
const acceptancesOf = (userId: string) =>
  count("SELECT 1 FROM terms_acceptances WHERE user_id = $1", [userId]);
const consentsOf = (userId: string) => count("SELECT 1 FROM consents WHERE user_id = $1", [userId]);
const auditOf = (userId: string) =>
  count("SELECT 1 FROM audit_log WHERE actor_user_id = $1", [userId]);
const unlinkedProofs = () => count("SELECT 1 FROM unlinked_proofs");
const markerOf = (userId: string) =>
  count("SELECT 1 FROM erased_accounts WHERE user_id = $1", [userId]);

async function addConsent(userId: string): Promise<void> {
  await env.admin.query(
    `INSERT INTO consents (user_id, purpose, policy_version, status)
     VALUES ($1, 'agent_conversation_retention', 'v1', 'granted')`,
    [userId],
  );
}

async function addAcceptance(userId: string, document: string, version: string): Promise<void> {
  await env.admin.query(
    "INSERT INTO terms_acceptances (user_id, document, version) VALUES ($1, $2, $3)",
    [userId, document, version],
  );
}

async function addAudit(merchantId: string, actorId: string, action: string): Promise<void> {
  await env.admin.query(
    "INSERT INTO audit_log (merchant_id, actor_user_id, action) VALUES ($1, $2, $3)",
    [merchantId, actorId, action],
  );
}

/** Runs as the API's database role, scoped to one person, as a request is. */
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

describe("the export", () => {
  test("holds what is kept about the person, from every merchant, and nothing about anyone else", async () => {
    const [shop, otherShop] = [await env.createMerchant(), await env.createMerchant()];
    const me = await person([[shop, "owner"]]);
    const other = await person([[shop, "admin"]]);
    const payment = await createPaidPayment(env, me);
    const refund = await requestRefund(env, me, payment.id, { amount_minor: 500 });
    expect(refund.statusCode).toBeLessThan(300);
    const otherPayment = await createPaidPayment(env, other);
    const otherRefund = await requestRefund(env, other, otherPayment.id, { amount_minor: 100 });
    const payout = await env.app.inject({
      method: "POST",
      url: "/v1/payouts",
      headers: {
        ...(await me.headers({ aal: "aal2", totpAt: new Date() })),
        "idempotency-key": randomUUID(),
      },
      payload: { amount_minor: 200 },
    });
    expect(payout.statusCode).toBe(201);
    const otherPayout = await env.app.inject({
      method: "POST",
      url: "/v1/payouts",
      headers: {
        ...(await other.headers({ aal: "aal2", totpAt: new Date() })),
        "idempotency-key": randomUUID(),
      },
      payload: { amount_minor: 50 },
    });
    expect(otherPayout.statusCode).toBe(201);
    await env.addMember(otherShop, me, "analyst");
    await addConsent(me.id);
    await addConsent(other.id);
    await addAcceptance(me.id, "privacy_policy", "2026-11-30");
    await addAudit(shop.id, me.id, "test.mine_in_shop");
    await addAudit(otherShop.id, me.id, "test.mine_in_other_shop");
    await addAudit(shop.id, other.id, "test.theirs");

    const response = await exportOf(me);

    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(data.user_id).toBe(me.id);
    expect(new Date(data.exported_at).getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(
      data.memberships
        .map((m: { merchant_id: string; role: string }) => `${m.merchant_id}:${m.role}`)
        .sort(),
    ).toEqual([`${shop.id}:owner`, `${otherShop.id}:analyst`].sort());
    expect(data.memberships.map((m: { merchant_name: string }) => m.merchant_name).sort()).toEqual(
      [shop.name, otherShop.name].sort(),
    );
    expect(data.terms_acceptances.map((t: { document: string }) => t.document).sort()).toEqual([
      "privacy_policy",
      "terms_of_service",
    ]);
    expect(data.consents).toHaveLength(1);
    expect(data.consents[0].purpose).toBe("agent_conversation_retention");
    const actions = data.actions.map((a: { action: string }) => a.action);
    expect(actions).toContain("test.mine_in_shop");
    expect(actions).toContain("test.mine_in_other_shop");
    expect(actions).not.toContain("test.theirs");
    expect(data.refunds_requested).toHaveLength(1);
    expect(data.refunds_requested[0].id).toBe(refund.json().data.id);
    expect(data.refunds_requested[0].amount_minor).toBe(500);
    expect(data.payouts_requested).toHaveLength(1);
    expect(data.payouts_requested[0].id).toBe(payout.json().data.id);
    expect(data.truncated).toEqual({
      actions: false,
      actions_about_you: false,
      refunds_requested: false,
      payouts_requested: false,
      notifications: false,
    });
    expect(data.notes.join(" ")).toMatch(/supabase/i);

    const everything = JSON.stringify(data);
    expect(everything).not.toContain(other.id);
    expect(everything).not.toContain(otherRefund.json().data.id);
    expect(everything).not.toContain(otherPayout.json().data.id);
  });

  test("lists the person's actions newest first", async () => {
    const shop = await env.createMerchant();
    const me = await person([[shop, "owner"]]);
    for (const [action, age] of [
      ["test.old", "3 days"],
      ["test.new", "1 hour"],
      ["test.middle", "1 day"],
    ] as const) {
      await env.admin.query(
        `INSERT INTO audit_log (merchant_id, actor_user_id, action, occurred_at)
         VALUES ($1, $2, $3, now() - interval '${age}')`,
        [shop.id, me.id, action],
      );
    }

    const data = (await exportOf(me)).json().data;

    expect(data.actions.map((a: { action: string }) => a.action)).toEqual([
      "test.new",
      "test.middle",
      "test.old",
    ]);
  });

  describe("a role change, which is an action of one person and about another", () => {
    async function roleChange(
      shopId: string,
      actor: string,
      target: string,
      from: string,
      to: string,
    ) {
      await env.admin.query(
        `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, detail)
         VALUES ($1, $2, 'team.role_changed', $3, $4)`,
        [shopId, actor, target, JSON.stringify({ from, to })],
      );
    }

    test("what was done to the person is listed, without who did it", async () => {
      const shop = await env.createMerchant();
      const [me, boss] = [await person([[shop, "analyst"]]), await person([[shop, "owner"]])];
      await roleChange(shop.id, boss.id, me.id, "support", "analyst");

      const data = (await exportOf(me)).json().data;

      expect(data.actions_about_you).toHaveLength(1);
      expect(data.actions_about_you[0]).toMatchObject({
        merchant_id: shop.id,
        action: "team.role_changed",
        detail: { from: "support", to: "analyst" },
      });
      expect(JSON.stringify(data)).not.toContain(boss.id);
    });

    test("what the person did to someone else is their own action, and the notes say whose id is in it", async () => {
      const shop = await env.createMerchant();
      const [me, member] = [await person([[shop, "owner"]]), await person([[shop, "analyst"]])];
      await roleChange(shop.id, me.id, member.id, "analyst", "admin");

      const data = (await exportOf(me)).json().data;

      expect(data.actions).toHaveLength(1);
      expect(data.actions[0].target).toBe(member.id);
      expect(data.actions_about_you).toEqual([]);
      expect(data.notes.join(" ")).toMatch(/another member's role/i);
    });
  });

  test("works for an account with no merchant and no accepted terms", async () => {
    const lonely = await env.createUser({ acceptedTerms: false });

    const response = await exportOf(lonely);

    expect(response.statusCode).toBe(200);
    expect(response.json().data.memberships).toEqual([]);
    expect(response.json().data.terms_acceptances).toEqual([]);
  });

  test("cuts a long list at the limit and says it did", async () => {
    const shop = await env.createMerchant();
    const me = await person([[shop, "owner"]]);
    await env.admin.query(
      `INSERT INTO audit_log (merchant_id, actor_user_id, action, occurred_at)
       SELECT $1, $2, 'bulk.' || n, now() - n * interval '1 second'
       FROM generate_series(1, ${EXPORT_LIST_LIMIT + 1}) AS n`,
      [shop.id, me.id],
    );

    const data = (await exportOf(me)).json().data;

    expect(data.actions).toHaveLength(EXPORT_LIST_LIMIT);
    expect(data.actions[0].action).toBe("bulk.1");
    expect(data.truncated.actions).toBe(true);
    expect(data.truncated.refunds_requested).toBe(false);
  });

  test("is never cached", async () => {
    const me = await env.createUser();

    const response = await exportOf(me);

    expect(response.headers["cache-control"]).toMatch(/no-store/);
  });

  test("is refused without a recent second factor", async () => {
    const me = await env.createUser();

    const response = await env.app.inject({
      method: "GET",
      url: "/v1/me/export",
      headers: await me.headers(),
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("step_up_required");
  });
});

describe("the erasure", () => {
  test("removes the person's links, unlinks the proofs, deletes the login and leaves the records that hold no person", async () => {
    const [shop, otherShop] = [await env.createMerchant(), await env.createMerchant()];
    const me = await person([[shop, "owner"]]);
    const peer = await person([[shop, "owner"]]);
    const payment = await createPaidPayment(env, me);
    const refund = await requestRefund(env, me, payment.id, { amount_minor: 500 });
    expect(refund.statusCode).toBeLessThan(300);
    await env.addMember(otherShop, me, "analyst");
    await addAcceptance(me.id, "privacy_policy", "2026-11-30");
    await addConsent(me.id);
    await addAudit(shop.id, me.id, "test.mine");
    const auditBefore = await auditOf(me.id);
    const proofsBefore = await unlinkedProofs();
    const ledgerBefore = await ledgerSum(env);

    const response = await erase(me);

    expect(response.statusCode).toBe(204);
    expect(await membershipsOf(me.id)).toBe(0);
    expect(await acceptancesOf(me.id)).toBe(0);
    expect(await consentsOf(me.id)).toBe(0);
    expect(await unlinkedProofs()).toBe(proofsBefore + 3);
    expect(env.identityAdmin.deleted).toContain(me.id);
    expect(await markerOf(me.id)).toBe(1);

    // What is kept: the person's actions (the id no longer leads to anyone once
    // the login is gone), the refund, the payment, and the other owner.
    expect(await auditOf(me.id)).toBe(auditBefore + 2);
    const left = await env.admin.query<{ merchant_id: string; target: string | null }>(
      "SELECT merchant_id, target FROM audit_log WHERE actor_user_id = $1 AND action = 'account.erased'",
      [me.id],
    );
    expect(left.rows.map((row) => row.merchant_id).sort()).toEqual([shop.id, otherShop.id].sort());
    expect(left.rows.every((row) => row.target === null)).toBe(true);
    expect(
      await count("SELECT 1 FROM refunds WHERE id = $1 AND created_by = $2", [
        refund.json().data.id,
        me.id,
      ]),
    ).toBe(1);
    expect(await count("SELECT 1 FROM payments WHERE id = $1", [payment.id])).toBe(1);
    expect(await ledgerSum(env)).toBe(ledgerBefore);
    expect(
      await count("SELECT 1 FROM memberships WHERE user_id = $1 AND role = 'owner'", [peer.id]),
    ).toBe(1);
  });

  test("keeps the proofs without the person: no column leads back to them", async () => {
    const me = await env.createUser();
    await addConsent(me.id);

    await erase(me);

    const columns = await env.admin.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'unlinked_proofs'`,
    );
    expect(
      columns.rows.map((row) => row.column_name).filter((name) => /user|actor|person/.test(name)),
    ).toEqual([]);
    const proofs = await env.admin.query("SELECT * FROM unlinked_proofs");
    expect(JSON.stringify(proofs.rows)).not.toContain(me.id);
    expect(JSON.stringify(proofs.rows)).toContain("terms_of_service");
    expect(JSON.stringify(proofs.rows)).toContain("agent_conversation_retention");
  });

  test("keeps the date of the erasure, not its moment, so no join on the date leads back to the person", async () => {
    const shop = await env.createMerchant();
    const me = await person([[shop, "analyst"]]);
    await erase(me);

    // The moment would be the same, to the microsecond, on the audit entry the
    // erasure wrote, on the marker and on every proof it unlinked.
    const joined = await env.admin.query(
      `SELECT a.actor_user_id FROM audit_log a
       JOIN unlinked_proofs p ON p.erased_at = a.occurred_at
       WHERE a.action = 'account.erased'`,
    );
    const marked = await env.admin.query(
      `SELECT m.user_id FROM erased_accounts m
       JOIN audit_log a ON a.occurred_at = m.erased_at
       WHERE a.action = 'account.erased'`,
    );
    const days = await env.admin.query<{ whole_days: boolean }>(
      `SELECT bool_and(erased_at = date_trunc('day', erased_at)) AS whole_days
       FROM (SELECT erased_at FROM unlinked_proofs UNION ALL SELECT erased_at FROM erased_accounts) d`,
    );
    expect(joined.rowCount).toBe(0);
    expect(marked.rowCount).toBe(0);
    expect(days.rows[0]?.whole_days).toBe(true);
  });

  test("is refused without a recent second factor, and changes nothing", async () => {
    const shop = await env.createMerchant();
    const me = await person([[shop, "analyst"]]);

    const response = await erase(me, { recentSecondFactor: false });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("step_up_required");
    expect(await membershipsOf(me.id)).toBe(1);
    expect(await acceptancesOf(me.id)).toBe(1);
    expect(env.identityAdmin.deleted).not.toContain(me.id);
    expect(await markerOf(me.id)).toBe(0);
  });

  test("works for someone who belongs to no merchant", async () => {
    const lonely = await env.createUser({ acceptedTerms: false });

    const response = await erase(lonely);

    expect(response.statusCode).toBe(204);
    expect(env.identityAdmin.deleted).toContain(lonely.id);
  });

  describe("the last owner of a merchant", () => {
    test("is refused with a 409 that names the merchant, and nothing changes", async () => {
      const [sole, shared] = [await env.createMerchant(), await env.createMerchant()];
      const me = await person([
        [sole, "owner"],
        [shared, "owner"],
      ]);
      await person([[shared, "owner"]]);
      await addConsent(me.id);

      const response = await erase(me);

      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe("last_owner");
      expect(response.json().error.message).toContain(sole.name);
      expect(response.json().error.message).not.toContain(shared.name);
      expect(await membershipsOf(me.id)).toBe(2);
      expect(await acceptancesOf(me.id)).toBe(1);
      expect(await consentsOf(me.id)).toBe(1);
      expect(await markerOf(me.id)).toBe(0);
      expect(env.identityAdmin.deleted).not.toContain(me.id);
    });

    test("names at most five merchants and counts the rest", async () => {
      const merchants = await Promise.all(Array.from({ length: 6 }, () => env.createMerchant()));
      const me = await person(
        merchants.map((merchant) => [merchant, "owner"] as [TestMerchant, Role]),
      );

      const response = await erase(me);

      expect(response.statusCode).toBe(409);
      const message: string = response.json().error.message;
      expect(message).toMatch(/and 1 more/);
      expect(merchants.filter((merchant) => message.includes(merchant.name))).toHaveLength(5);
    });

    test("an owner with another owner beside them may erase, and that owner stays", async () => {
      const shop = await env.createMerchant();
      const [leaving, staying] = [await person([[shop, "owner"]]), await person([[shop, "owner"]])];

      const response = await erase(leaving);

      expect(response.statusCode).toBe(204);
      expect(await membershipsOf(leaving.id)).toBe(0);
      expect(await membershipsOf(staying.id)).toBe(1);
    });

    test("can leave once they have handed ownership over", async () => {
      const shop = await env.createMerchant();
      const [owner, admin] = [await person([[shop, "owner"]]), await person([[shop, "admin"]])];
      expect((await erase(owner)).statusCode).toBe(409);
      await env.admin.query("UPDATE memberships SET role = 'owner' WHERE user_id = $1", [admin.id]);

      const response = await erase(owner);

      expect(response.statusCode).toBe(204);
    });

    test("two owners erasing at the same moment cannot both go, and one stays", async () => {
      const outcomes: string[] = [];
      for (let round = 0; round < 8; round += 1) {
        const shop = await env.createMerchant();
        const [a, b] = [await person([[shop, "owner"]]), await person([[shop, "owner"]])];

        const [first, second] = await Promise.all([erase(a), erase(b)]);

        outcomes.push([first.statusCode, second.statusCode].sort().join("+"));
        expect(
          await count("SELECT 1 FROM memberships WHERE merchant_id = $1 AND role = 'owner'", [
            shop.id,
          ]),
        ).toBe(1);
      }

      expect(outcomes).toEqual(Array(8).fill("204+409"));
    });
  });

  describe("when the identity provider cannot be reached", () => {
    test("answers 502 with the data already gone, and a second call finishes the job", async () => {
      const shop = await env.createMerchant();
      const me = await person([[shop, "analyst"]]);
      env.identityAdmin.failNext(1);

      const first = await erase(me);

      expect(first.statusCode).toBe(502);
      expect(first.json().error.code).toBe("identity_deletion_failed");
      expect(await membershipsOf(me.id)).toBe(0);
      expect(await acceptancesOf(me.id)).toBe(0);
      expect(env.identityAdmin.deleted).not.toContain(me.id);
      const proofs = await unlinkedProofs();

      const second = await erase(me);

      expect(second.statusCode).toBe(204);
      expect(env.identityAdmin.deleted).toContain(me.id);
      expect(await unlinkedProofs()).toBe(proofs);
    });
  });

  test("the same person erasing twice at the same moment leaves one note for the merchant, not two", async () => {
    const shop = await env.createMerchant();
    const me = await person([[shop, "analyst"]]);

    const [first, second] = await Promise.all([erase(me), erase(me)]);

    expect([first.statusCode, second.statusCode]).toEqual([204, 204]);
    expect(
      await count(
        "SELECT 1 FROM audit_log WHERE actor_user_id = $1 AND action = 'account.erased'",
        [me.id],
      ),
    ).toBe(1);
  });

  test("done twice does no more the second time", async () => {
    const shop = await env.createMerchant();
    const me = await person([[shop, "analyst"]]);
    await erase(me);
    const proofs = await unlinkedProofs();
    const audit = await auditOf(me.id);

    const again = await erase(me);

    expect(again.statusCode).toBe(204);
    expect(await unlinkedProofs()).toBe(proofs);
    expect(await auditOf(me.id)).toBe(audit);
  });

  describe("afterwards, the token of the erased account", () => {
    test("is refused everywhere else, so it cannot write the person back in", async () => {
      const shop = await env.createMerchant();
      const me = await person([[shop, "analyst"]]);
      await erase(me);

      const profile = await env.app.inject({
        method: "GET",
        url: "/v1/me",
        headers: await me.headers(),
      });
      const accept = await env.app.inject({
        method: "POST",
        url: "/v1/terms/accept",
        headers: await me.headers(),
        payload: { version: CURRENT_TERMS_VERSION },
      });
      const exported = await exportOf(me);

      expect(profile.statusCode).toBe(401);
      expect(accept.statusCode).toBe(401);
      expect(exported.statusCode).toBe(401);
      expect(await acceptancesOf(me.id)).toBe(0);
    });

    test("says so with a code of its own, so a person whose erasure stopped half way can be told to finish it", async () => {
      const shop = await env.createMerchant();
      const me = await person([[shop, "analyst"]]);
      env.identityAdmin.failNext(1);
      await erase(me);

      const profile = await env.app.inject({
        method: "GET",
        url: "/v1/me",
        headers: await me.headers(),
      });
      const stranger = await env.app.inject({
        method: "GET",
        url: "/v1/me",
        headers: { authorization: "Bearer not-a-token" },
      });

      expect(profile.statusCode).toBe(401);
      expect(profile.json().error.code).toBe("account_erased");
      expect(stranger.json().error.code).toBe("unauthenticated");
    });

    test("cannot write while the erasure is under way: a request waits for it and then finds the marker", async () => {
      const me = await env.createUser({ acceptedTerms: false });
      // What the erasure holds from its first statement to its commit.
      await env.admin.query("BEGIN");
      await env.admin.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [me.id]);
      let settled = false;
      const pending = (async () =>
        env.app.inject({
          method: "POST",
          url: "/v1/terms/accept",
          headers: await me.headers(),
          payload: { version: CURRENT_TERMS_VERSION },
        }))().finally(() => {
        settled = true;
      });

      try {
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(settled).toBe(false);
        await env.admin.query("INSERT INTO erased_accounts (user_id) VALUES ($1)", [me.id]);
      } finally {
        await env.admin.query("COMMIT");
      }
      const response = await pending;

      expect(response.statusCode).toBe(401);
      expect(response.json().error.code).toBe("account_erased");
      expect(await acceptancesOf(me.id)).toBe(0);
    });

    test("does not stop anyone else", async () => {
      const shop = await env.createMerchant();
      const [gone, staying] = [
        await person([[shop, "analyst"]]),
        await person([[shop, "analyst"]]),
      ];
      await erase(gone);

      const response = await env.app.inject({
        method: "GET",
        url: "/v1/me",
        headers: await staying.headers(),
      });

      expect(response.statusCode).toBe(200);
    });
  });
});

describe("the database's own rules, whatever code asks", () => {
  test("it refuses to remove the last owner of a merchant even without the route", async () => {
    const shop = await env.createMerchant();
    const owner = await person([[shop, "owner"]]);

    const code = await codeOf(() =>
      asApp(owner.id, (client) =>
        client.query("DELETE FROM memberships WHERE merchant_id = $1 AND user_id = $2", [
          shop.id,
          owner.id,
        ]),
      ),
    );

    expect(code).toBe(CHECK_VIOLATION);
    expect(await membershipsOf(owner.id)).toBe(1);
  });

  test("it lets a member who is not the last owner be removed", async () => {
    const shop = await env.createMerchant();
    const [owner, analyst] = [await person([[shop, "owner"]]), await person([[shop, "analyst"]])];

    const removedAnalyst = await asApp(analyst.id, (client) =>
      client.query("DELETE FROM memberships WHERE user_id = $1", [analyst.id]),
    );

    expect(removedAnalyst.rowCount).toBe(1);
    expect(await membershipsOf(owner.id)).toBe(1);
  });

  test("a person can remove only their own membership", async () => {
    const shop = await env.createMerchant();
    const [me, someone] = [await person([[shop, "analyst"]]), await person([[shop, "analyst"]])];

    const result = await asApp(me.id, (client) =>
      client.query("DELETE FROM memberships WHERE user_id = $1", [someone.id]),
    );

    expect(result.rowCount).toBe(0);
    expect(await membershipsOf(someone.id)).toBe(1);
  });

  test("a proof that is deleted, by any code, leaves its unlinked copy", async () => {
    const me = await env.createUser();
    const before = await unlinkedProofs();

    await asApp(me.id, (client) =>
      client.query("DELETE FROM terms_acceptances WHERE user_id = $1", [me.id]),
    );

    expect(await unlinkedProofs()).toBe(before + 1);
  });

  test("a person can delete only their own proofs", async () => {
    const [me, someone] = [await env.createUser(), await env.createUser()];

    const result = await asApp(me.id, (client) =>
      client.query("DELETE FROM terms_acceptances WHERE user_id = $1", [someone.id]),
    );

    expect(result.rowCount).toBe(0);
    expect(await acceptancesOf(someone.id)).toBe(1);
  });

  test("scoped to one person, with no merchant chosen, the API's role reads only that person's actions and refund requests", async () => {
    const shop = await env.createMerchant();
    const [me, other] = [await person([[shop, "owner"]]), await person([[shop, "admin"]])];
    await addAudit(shop.id, me.id, "test.mine_scoped");
    await addAudit(shop.id, other.id, "test.theirs_scoped");
    const payment = await createPaidPayment(env, other);
    const refund = await requestRefund(env, other, payment.id, { amount_minor: 100 });
    expect(refund.statusCode).toBeLessThan(300);

    const actions = await asApp(me.id, (client) =>
      client.query<{ actor_user_id: string }>("SELECT actor_user_id FROM audit_log"),
    );
    const refunds = await asApp(me.id, (client) => client.query("SELECT id FROM refunds"));

    expect(actions.rowCount).toBeGreaterThan(0);
    expect(actions.rows.every((row) => row.actor_user_id === me.id)).toBe(true);
    expect(refunds.rowCount).toBe(0);
  });

  test("with a merchant selected, those policies add nothing: a person's rows of another merchant stay hidden", async () => {
    const [shopA, shopB] = [await env.createMerchant(), await env.createMerchant()];
    const me = await person([[shopA, "owner"]]);
    const payment = await createPaidPayment(env, me);
    const refund = await requestRefund(env, me, payment.id, { amount_minor: 100 });
    expect(refund.statusCode).toBeLessThan(300);
    await addAudit(shopA.id, me.id, "test.in_a");
    await env.addMember(shopB, me, "analyst");
    await env.admin.query(
      `INSERT INTO audit_log (merchant_id, actor_user_id, action, target)
       VALUES ($1, $2, 'team.role_changed', $3)`,
      [shopA.id, randomUUID(), me.id],
    );

    const inB = await asApp(
      me.id,
      async (client) => ({
        actions: await client.query("SELECT merchant_id FROM audit_log"),
        refunds: await client.query("SELECT id FROM refunds"),
      }),
      shopB.id,
    );

    expect(inB.actions.rowCount).toBe(0);
    expect(inB.refunds.rowCount).toBe(0);
  });

  test("the API's role cannot back-date an audit entry, so none can be made old enough to purge at once", async () => {
    const shop = await env.createMerchant();
    const me = await person([[shop, "owner"]]);

    const code = await codeOf(() =>
      asApp(
        me.id,
        (client) =>
          client.query(
            `INSERT INTO audit_log (merchant_id, actor_user_id, action, occurred_at)
             VALUES ($1, $2, 'test.backdated', now() - interval '10 years')`,
            [shop.id, me.id],
          ),
        shop.id,
      ),
    );
    const honest = await asApp(
      me.id,
      (client) =>
        client.query(
          "INSERT INTO audit_log (merchant_id, actor_user_id, action) VALUES ($1, $2, 'test.honest')",
          [shop.id, me.id],
        ),
      shop.id,
    );

    expect(code).toBe(PERMISSION_DENIED);
    expect(honest.rowCount).toBe(1);
  });

  test.each([
    ["read the unlinked proofs", "SELECT * FROM unlinked_proofs"],
    [
      "write an unlinked proof",
      "INSERT INTO unlinked_proofs (kind, subject, version, recorded_at) VALUES ('terms_acceptance', 'x', 'y', now())",
    ],
    ["delete an unlinked proof", "DELETE FROM unlinked_proofs"],
    ["rewrite an unlinked proof", "UPDATE unlinked_proofs SET erased_at = now()"],
  ])("the API's role cannot %s", async (_what, sql) => {
    expect(await codeOf(() => env.appPool.query(sql))).toBe(PERMISSION_DENIED);
  });

  test("the API's role sees only its own person's marker, and cannot write another's", async () => {
    const [me, someone] = [randomUUID(), randomUUID()];
    await env.admin.query("INSERT INTO erased_accounts (user_id) VALUES ($1)", [someone]);

    const seen = await asApp(me, (client) => client.query("SELECT user_id FROM erased_accounts"));
    const forged = await codeOf(() =>
      asApp(me, (client) =>
        client.query("INSERT INTO erased_accounts (user_id) VALUES ($1)", [randomUUID()]),
      ),
    );

    expect(seen.rowCount).toBe(0);
    expect(forged).toBe(PERMISSION_DENIED);
  });

  test("a marker's date is the day it was written: the writer cannot choose it", async () => {
    const me = randomUUID();

    const backdated = await codeOf(() =>
      asApp(me, (client) =>
        client.query(
          "INSERT INTO erased_accounts (user_id, erased_at) VALUES ($1, now() - interval '30 days')",
          [me],
        ),
      ),
    );
    await asApp(me, (client) =>
      client.query("INSERT INTO erased_accounts (user_id) VALUES ($1)", [me]),
    );

    expect(backdated).toBe(PERMISSION_DENIED);
    const age = await env.admin.query<{ age: number }>(
      "SELECT extract(epoch FROM now() - erased_at)::int AS age FROM erased_accounts WHERE user_id = $1",
      [me],
    );
    // Today, to the day: more than a moment ago and less than a day and a bit.
    expect(age.rows[0]?.age).toBeGreaterThanOrEqual(0);
    expect(age.rows[0]?.age).toBeLessThan(24 * 60 * 60 + 60);
  });

  test("a marker cannot be rewritten or removed by the API's role", async () => {
    const me = randomUUID();
    await asApp(me, (client) =>
      client.query("INSERT INTO erased_accounts (user_id) VALUES ($1)", [me]),
    );

    expect(
      await codeOf(() =>
        asApp(me, (client) =>
          client.query("UPDATE erased_accounts SET erased_at = now() - interval '1 year'"),
        ),
      ),
    ).toBe(PERMISSION_DENIED);
    expect(
      await codeOf(() => asApp(me, (client) => client.query("DELETE FROM erased_accounts"))),
    ).toBe(PERMISSION_DENIED);
  });
});
