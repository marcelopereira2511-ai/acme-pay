import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createTestEnvironment, type TestEnvironment, type TestUser } from "./fixtures.ts";

let env: TestEnvironment;

const MAX_POLLS = 200;
const RACE_TEST_TIMEOUT_MS = 30_000;
// The database's own code for "this person belongs to a merchant already": not a standard
// unique violation, so no other constraint can be mistaken for it.
const ALREADY_A_MEMBER = "AM409";
const INSUFFICIENT_PRIVILEGE = "42501";
const INVALID_AUTHORIZATION = "28000";
const NOT_IN_PREREQUISITE_STATE = "55000";

beforeAll(async () => {
  env = await createTestEnvironment();
});

afterAll(async () => {
  await env.close();
});

/**
 * How many merchants this person has made through the API: each one writes an audit entry
 * naming its maker. The database is shared with other test files, so nothing here counts all.
 */
async function madeBy(user: TestUser): Promise<number> {
  const result = await env.admin.query(
    "SELECT count(*)::int AS n FROM audit_log WHERE actor_user_id = $1 AND action = 'merchant.created'",
    [user.id],
  );
  return result.rows[0].n;
}

/** Waits until this many sessions of the test database are queued behind a lock. */
async function waitForWaiters(count: number): Promise<void> {
  for (let attempt = 0; attempt < MAX_POLLS; attempt += 1) {
    // Inside a transaction the statistics views keep the first answer they gave.
    await env.admin.query("SELECT pg_stat_clear_snapshot()");
    const waiting = await env.admin.query(
      `SELECT 1 FROM pg_stat_activity
       WHERE wait_event_type = 'Lock' AND wait_event = 'advisory'
         AND datname = current_database() AND query LIKE '%create_first_merchant%'`,
    );
    if ((waiting.rowCount ?? 0) >= count) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`fewer than ${count} requests ever waited for the lock`);
}

async function create(user: TestUser, payload: unknown) {
  const response = await env.app.inject({
    method: "POST",
    url: "/v1/merchants",
    headers: await user.headers(),
    payload: payload as Record<string, unknown>,
  });
  return { status: response.statusCode, body: response.json() };
}

/** Runs as the API's database role, scoped to a person (and maybe a merchant), as a request is. */
async function asApp<Result>(
  userId: string | undefined,
  work: (client: pg.PoolClient) => Promise<Result>,
  merchantId?: string,
): Promise<Result> {
  const client = await env.appPool.connect();
  try {
    await client.query("BEGIN");
    if (userId !== undefined) {
      await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    }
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
  } catch (error) {
    return (error as { code?: string }).code ?? "no code";
  }
  return "no error";
}

describe("creating the first merchant", () => {
  test("a person with no merchant creates one and becomes its owner", async () => {
    const person = await env.createUser();

    const result = await create(person, { name: "  Acme Coffee  " });

    expect(result.status).toBe(201);
    expect(result.body.data).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      name: "Acme Coffee",
      status: "active",
      is_demo: false,
      role: "owner",
    });
    const me = await env.app.inject({
      method: "GET",
      url: "/v1/me",
      headers: await person.headers(),
    });
    expect(me.json().data.memberships).toEqual([
      expect.objectContaining({ merchant_id: result.body.data.id, role: "owner", is_demo: false }),
    ]);
    const seen = await env.app.inject({
      method: "GET",
      url: "/v1/merchant",
      headers: await person.headers(),
    });
    expect(seen.json().data).toMatchObject({ id: result.body.data.id, name: "Acme Coffee" });
  });

  test("writes an audit entry in the same transaction, naming who made it", async () => {
    const person = await env.createUser();

    const result = await create(person, { name: "Audited" });

    const entries = await env.admin.query(
      "SELECT actor_user_id, action, target, trace_id FROM audit_log WHERE merchant_id = $1",
      [result.body.data.id],
    );
    expect(entries.rows).toEqual([
      {
        actor_user_id: person.id,
        action: "merchant.created",
        target: result.body.data.id,
        trace_id: expect.stringMatching(/^req_/),
      },
    ]);
  });

  test("never makes a demo merchant, whatever the body says", async () => {
    const person = await env.createUser();

    const result = await create(person, { name: "Not a demo", is_demo: true });

    expect(result.status).toBe(400);
    const made = await create(person, { name: "Not a demo" });
    expect(made.body.data.is_demo).toBe(false);
  });

  test("two people may give their merchants the same name", async () => {
    const [one, two] = [await env.createUser(), await env.createUser()];

    expect((await create(one, { name: "Same name" })).status).toBe(201);
    expect((await create(two, { name: "Same name" })).status).toBe(201);
  });
});

describe("who may create one", () => {
  test("a person who already belongs to a merchant may not, and nothing is made", async () => {
    const person = await env.createUser();
    const existing = await env.createMerchant();
    await env.addMember(existing, person, "analyst");

    const result = await create(person, { name: "A second one" });

    expect(result.status).toBe(409);
    expect(result.body.error.code).toBe("already_a_member");
    expect(await madeBy(person)).toBe(0);
  });

  test("a person who has not accepted the terms may not", async () => {
    const person = await env.createUser({ acceptedTerms: false });

    const result = await create(person, { name: "Too early" });

    expect(result.status).toBe(403);
    expect(result.body.error.code).toBe("terms_not_accepted");
    expect(await madeBy(person)).toBe(0);
  });

  test("the token of an erased account may not", async () => {
    const person = await env.createUser();
    await env.admin.query("INSERT INTO erased_accounts (user_id) VALUES ($1)", [person.id]);

    const result = await create(person, { name: "From the grave" });

    expect(result.status).toBe(401);
    expect(result.body.error.code).toBe("account_erased");
    expect(await madeBy(person)).toBe(0);
  });

  test("a request with no token may not", async () => {
    const response = await env.app.inject({
      method: "POST",
      url: "/v1/merchants",
      payload: { name: "Anonymous" },
    });

    expect(response.statusCode).toBe(401);
  });

  test(
    "two requests of one person at the same moment make one merchant",
    async () => {
      const person = await env.createUser();
      // Hold the person's lock, as a request that is half way through would: both requests then
      // wait at it, neither having looked yet, and are let through together.
      await env.admin.query("BEGIN");
      await env.admin.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('first-merchant:' || $1::text, 0))",
        [person.id],
      );
      const both = Promise.all([
        create(person, { name: "Race" }),
        create(person, { name: "Race" }),
      ]);
      try {
        await waitForWaiters(2);
      } finally {
        // Ends the transaction either way, so a failure here leaves no lock for the next test.
        await env.admin.query("COMMIT");
      }

      const results = await both;

      expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
      expect(await madeBy(person)).toBe(1);
      const memberships = await env.admin.query("SELECT 1 FROM memberships WHERE user_id = $1", [
        person.id,
      ]);
      expect(memberships.rowCount).toBe(1);
    },
    RACE_TEST_TIMEOUT_MS,
  );
});

describe("what the body may hold", () => {
  test.each([
    ["no name", {}],
    ["a name that is not text", { name: 7 }],
    ["a blank name", { name: "   " }],
    ["a name of 201 characters", { name: "a".repeat(201) }],
    ["a name with a control character", { name: "Acme\u0000Coffee" }],
    ["a name with a C1 control character", { name: "Acme\u0085Coffee" }],
    ["a name that only has an invisible character", { name: "​" }],
    ["a name with a right-to-left override", { name: "Acme‮eeffoC" }],
    ["a name with a line separator", { name: "Acme Coffee" }],
    ["a role", { name: "Acme", role: "owner" }],
    ["a status", { name: "Acme", status: "suspended" }],
    ["a merchant id", { name: "Acme", id: randomUUID() }],
    ["no body at all", undefined],
  ])("refuses %s, and makes nothing", async (_label, payload) => {
    const person = await env.createUser();

    const result = await create(person, payload);

    expect(result.status).toBe(400);
    expect(await madeBy(person)).toBe(0);
  });

  test("takes a name of exactly 200 characters", async () => {
    const person = await env.createUser();

    expect((await create(person, { name: "a".repeat(200) })).status).toBe(201);
  });
});

describe("the database lets only this door through", () => {
  test("the API's role cannot insert a merchant or a membership itself", async () => {
    const person = randomUUID();

    expect(
      await codeOf(() =>
        asApp(person, (client) => client.query("INSERT INTO merchants (name) VALUES ('Direct')")),
      ),
    ).toBe(INSUFFICIENT_PRIVILEGE);
    expect(
      await codeOf(() =>
        asApp(person, (client) =>
          client.query(
            "INSERT INTO memberships (merchant_id, user_id, role) VALUES ($1, $2, 'owner')",
            [randomUUID(), person],
          ),
        ),
      ),
    ).toBe(INSUFFICIENT_PRIVILEGE);
  });

  test("the function refuses a request with no person", async () => {
    expect(
      await codeOf(() =>
        asApp(undefined, (client) =>
          client.query("SELECT create_first_merchant('No one', 'req_x')"),
        ),
      ),
    ).toBe(INVALID_AUTHORIZATION);
  });

  test("the function refuses a request acting inside a merchant", async () => {
    const person = await env.createUser();
    const merchant = await env.createMerchant();

    expect(
      await codeOf(() =>
        asApp(
          person.id,
          (client) => client.query("SELECT create_first_merchant('Inside', 'req_x')"),
          merchant.id,
        ),
      ),
    ).toBe(NOT_IN_PREREQUISITE_STATE);
  });

  test("the function refuses a transaction that is not read committed, where its check could miss a merchant", async () => {
    const person = await env.createUser();
    const client = await env.appPool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await client.query("SELECT set_config('app.user_id', $1, true)", [person.id]);
      const code = await codeOf(() =>
        client.query("SELECT create_first_merchant('Snapshot', 'req_x')"),
      );

      expect(code).toBe(NOT_IN_PREREQUISITE_STATE);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  test("the function refuses a person who belongs to a merchant already", async () => {
    const person = await env.createUser();
    const merchant = await env.createMerchant();
    await env.addMember(merchant, person, "support");

    expect(
      await codeOf(() =>
        asApp(person.id, (client) =>
          client.query("SELECT create_first_merchant('Again', 'req_x')"),
        ),
      ),
    ).toBe(ALREADY_A_MEMBER);
  });

  test("only the API's role may call it", async () => {
    const outsiders = await env.admin.query(
      `SELECT r.rolname FROM pg_roles r
       WHERE r.rolname IN ('acme_system', 'acme_webhook', 'acme_reports', 'acme_evals')
         AND has_function_privilege(r.rolname, 'create_first_merchant(text, text)', 'EXECUTE')`,
    );

    expect(outsiders.rows).toEqual([]);
  });
});
