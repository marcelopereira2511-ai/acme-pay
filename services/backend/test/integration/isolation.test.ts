import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { setMerchantScope, setUserScope, withTransaction } from "../../src/db/tenant.ts";
import {
  createTestEnvironment,
  type TestEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";

let env: TestEnvironment;
let merchantA: TestMerchant;
let merchantB: TestMerchant;
let ownerA: TestUser;
let ownerB: TestUser;

beforeAll(async () => {
  // A pool of one: every request and every query below shares a single connection.
  env = await createTestEnvironment({ poolSize: 1 });
  merchantA = await env.createMerchant();
  merchantB = await env.createMerchant();
  ownerA = await env.createUser();
  ownerB = await env.createUser();
  await env.addMember(merchantA, ownerA, "owner");
  await env.addMember(merchantB, ownerB, "owner");
});

afterAll(async () => {
  await env.close();
});

describe("isolation between merchants, through the API", () => {
  test("a user reads their own merchant", async () => {
    const response = await env.app.inject({
      method: "GET",
      url: "/v1/merchant",
      headers: await ownerA.headers(),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({ id: merchantA.id, role: "owner" });
  });

  test("asking for another merchant answers not found, as if it did not exist", async () => {
    const headers = { ...(await ownerA.headers()), "x-merchant-id": merchantB.id };

    const other = await env.app.inject({ method: "GET", url: "/v1/merchant", headers });
    const missing = await env.app.inject({
      method: "GET",
      url: "/v1/merchant",
      headers: { ...headers, "x-merchant-id": "6f9619ff-8b86-4011-b42d-00c04fc964ff" },
    });

    expect(other.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(other.json().error.code).toBe(missing.json().error.code);
  });

  test("the team list never includes members of another merchant", async () => {
    const response = await env.app.inject({
      method: "GET",
      url: "/v1/team",
      headers: await ownerA.headers(),
    });

    const userIds = response.json().data.map((member: { user_id: string }) => member.user_id);
    expect(userIds).toEqual([ownerA.id]);
  });

  test("/v1/me lists only the caller's own memberships", async () => {
    const response = await env.app.inject({
      method: "GET",
      url: "/v1/me",
      headers: await ownerA.headers(),
    });

    const merchantIds = response
      .json()
      .data.memberships.map((membership: { merchant_id: string }) => membership.merchant_id);
    expect(merchantIds).toEqual([merchantA.id]);
  });
});

describe("isolation between merchants, in the database itself", () => {
  test("scoped to merchant A, a query for merchant B's rows returns zero rows", async () => {
    const rows = await withTransaction(env.appPool, async (client) => {
      await setUserScope(client, ownerA.id);
      await setMerchantScope(client, merchantA.id);
      const memberships = await client.query("SELECT 1 FROM memberships WHERE merchant_id = $1", [
        merchantB.id,
      ]);
      const merchants = await client.query("SELECT 1 FROM merchants WHERE id = $1", [merchantB.id]);
      return { memberships: memberships.rowCount, merchants: merchants.rowCount };
    });

    expect(rows).toEqual({ memberships: 0, merchants: 0 });
  });

  test("a query with no WHERE clause still returns only the scoped merchant", async () => {
    const merchantIds = await withTransaction(env.appPool, async (client) => {
      await setUserScope(client, ownerA.id);
      await setMerchantScope(client, merchantA.id);
      const result = await client.query<{ id: string }>("SELECT id FROM merchants");
      return result.rows.map((row) => row.id);
    });

    expect(merchantIds).toEqual([merchantA.id]);
  });

  test("with no scope set, every table reads as empty", async () => {
    const counts = await withTransaction(env.appPool, async (client) => {
      const merchants = await client.query("SELECT 1 FROM merchants");
      const memberships = await client.query("SELECT 1 FROM memberships");
      const audit = await client.query("SELECT 1 FROM audit_log");
      return [merchants.rowCount, memberships.rowCount, audit.rowCount];
    });

    expect(counts).toEqual([0, 0, 0]);
  });

  test("an update aimed at another merchant's membership changes nothing", async () => {
    const updated = await withTransaction(env.appPool, async (client) => {
      await setUserScope(client, ownerA.id);
      await setMerchantScope(client, merchantA.id);
      const result = await client.query(
        "UPDATE memberships SET role = 'support' WHERE merchant_id = $1",
        [merchantB.id],
      );
      return result.rowCount;
    });

    const role = await env.admin.query("SELECT role FROM memberships WHERE merchant_id = $1", [
      merchantB.id,
    ]);
    expect(updated).toBe(0);
    expect(role.rows[0].role).toBe("owner");
  });
});

describe("the connection pool does not carry a merchant from one request to the next", () => {
  test("after a request for merchant A, the same connection has no scope left", async () => {
    await env.app.inject({ method: "GET", url: "/v1/team", headers: await ownerA.headers() });

    // The pool holds one connection, so this is the connection that request used.
    const leftover = await env.appPool.query<{ merchant: string | null; rows: string }>(
      `SELECT current_setting('app.merchant_id', true) AS merchant,
              (SELECT count(*) FROM memberships) AS rows`,
    );

    expect(leftover.rows[0]?.merchant ?? "").toBe("");
    expect(leftover.rows[0]?.rows).toBe("0");
  });

  test("a request for merchant B right after merchant A sees only merchant B", async () => {
    await env.app.inject({ method: "GET", url: "/v1/team", headers: await ownerA.headers() });

    const response = await env.app.inject({
      method: "GET",
      url: "/v1/team",
      headers: await ownerB.headers(),
    });

    const userIds = response.json().data.map((member: { user_id: string }) => member.user_id);
    expect(userIds).toEqual([ownerB.id]);
  });

  test("a failed request rolls back and leaves no scope behind either", async () => {
    const failed = await env.app.inject({
      method: "PATCH",
      url: `/v1/team/${ownerA.id}`,
      headers: await ownerA.headers(),
      payload: { role: "admin" },
    });

    const leftover = await env.appPool.query<{ merchant: string | null }>(
      "SELECT current_setting('app.merchant_id', true) AS merchant",
    );

    expect(failed.statusCode).toBe(403);
    expect(leftover.rows[0]?.merchant ?? "").toBe("");
  });

  test("a plain SET, the mistake this design avoids, would leak the merchant", async () => {
    const client = await env.appPool.connect();
    try {
      await client.query("SELECT set_config('app.merchant_id', $1, false)", [merchantA.id]);
    } finally {
      client.release();
    }

    const leaked = await env.appPool.query<{ merchant: string }>(
      "SELECT current_setting('app.merchant_id', true) AS merchant",
    );
    await env.appPool.query("RESET app.merchant_id");

    expect(leaked.rows[0]?.merchant).toBe(merchantA.id);
  });
});

describe("privileges of the application role", () => {
  test("it cannot bypass row-level security and is not a superuser", async () => {
    const result = await env.appPool.query<{ rolbypassrls: boolean; rolsuper: boolean }>(
      "SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user",
    );

    expect(result.rows[0]).toEqual({ rolbypassrls: false, rolsuper: false });
  });

  test.each([
    ["update the audit log", "UPDATE audit_log SET action = 'tampered'"],
    ["delete from the audit log", "DELETE FROM audit_log"],
    ["update a terms acceptance", "UPDATE terms_acceptances SET version = 'x'"],
    [
      "move a membership to another merchant",
      "UPDATE memberships SET merchant_id = gen_random_uuid()",
    ],
    ["create a merchant", "INSERT INTO merchants (name) VALUES ('rogue')"],
    ["turn row-level security off", "ALTER TABLE merchants DISABLE ROW LEVEL SECURITY"],
  ])("it is not allowed to %s", async (_action, sql) => {
    const attempt = env.appPool.query(sql);

    await expect(attempt).rejects.toThrow(/permission denied|must be owner/);
  });

  // Since phase 5c-2 a person may leave a merchant and erase their own proofs
  // (ADR 0017), but only as that person: with nobody in scope, nothing is theirs.
  test.each([
    ["a membership", "memberships"],
    ["a terms acceptance", "terms_acceptances"],
    ["a consent", "consents"],
  ])(
    "it deletes %s only as the person it belongs to, so with none in scope it deletes nothing",
    async (_what, table) => {
      const shop = await env.createMerchant();
      const user = await env.createUser();
      await env.addMember(shop, user, "analyst");
      await env.admin.query(
        "INSERT INTO consents (user_id, purpose, policy_version, status) VALUES ($1, 'agent_conversation_retention', 'v1', 'granted')",
        [user.id],
      );

      const result = await env.appPool.query(`DELETE FROM ${table} WHERE user_id = $1`, [user.id]);

      expect(result.rowCount).toBe(0);
    },
  );
});
