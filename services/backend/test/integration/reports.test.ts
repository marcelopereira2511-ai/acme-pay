import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { SqlProposal, SupportAgent } from "../../src/api/agents-client.ts";
import { setMerchantScope, withTransaction } from "../../src/db/tenant.ts";
import { runReportQuery } from "../../src/reports/run-query.ts";
import {
  createTestEnvironment,
  type TestEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";
import { adminInMerchant } from "./flows.ts";

// Phase 9 (ADR 0025): a model proposes SQL; the API checks it and runs it as the
// reports role, read-only, inside the asker's merchant. These tests run the real
// guard, the real role and the real views.

let proposal: SqlProposal = { sql: null, reason: "x", model: "gemini-test", prompt_version: "t" };
const agent: SupportAgent = {
  ask: async () => {
    throw new Error("not used here");
  },
  proposeSql: async () => proposal,
};

let env: TestEnvironment;
let mine: TestMerchant;
let theirs: TestMerchant;
let analyst: TestUser;

async function addPayment(merchant: TestMerchant, amount: number, status = "created") {
  await adminInMerchant(
    env,
    merchant.id,
    `INSERT INTO payments (merchant_id, amount_minor, currency, description, status)
     VALUES ($1, $2, 'EUR', 'Report test', $3)`,
    [merchant.id, amount, status],
  );
}

beforeAll(async () => {
  env = await createTestEnvironment({ supportAgent: agent });
  mine = await env.createMerchant();
  theirs = await env.createMerchant();
  analyst = await env.createUser();
  await env.addMember(mine, analyst, "analyst");
  for (const amount of [1000, 2000, 3000]) {
    await addPayment(mine, amount);
  }
  for (const amount of [99_999, 88_888]) {
    await addPayment(theirs, amount);
  }
});

afterAll(async () => {
  await env.close();
});

async function ask(sql: string | null) {
  proposal = {
    sql,
    reason: sql === null ? "not a report" : null,
    model: "gemini-test",
    prompt_version: "t",
  };
  return env.app.inject({
    method: "POST",
    url: "/v1/reports/questions",
    headers: { ...(await analyst.headers()), "x-merchant-id": mine.id },
    payload: { question: "how much?" },
  });
}

/** Runs SQL as the route does, skipping the guard: what the database alone allows. */
function unguarded(sql: string, merchantId = mine.id) {
  return withTransaction(env.appPool, async (client) => {
    await setMerchantScope(client, merchantId);
    return runReportQuery(client, sql);
  });
}

describe("a question answered with rows", () => {
  test("only the asker's merchant is counted", async () => {
    const response = await ask("SELECT count(*) AS n, sum(amount_minor) AS total FROM payments");

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      sql: "SELECT count(*) AS n, sum(amount_minor) AS total FROM payments",
      declined: false,
      columns: ["n", "total"],
      rows: [["3", "6000"]],
      truncated: false,
      model: "gemini-test",
    });
  });

  test("a declined question runs nothing and says so", async () => {
    const response = await ask(null);

    expect(response.json().data).toMatchObject({ sql: null, declined: true, rows: [] });
  });

  test("a query outside the allow-list is refused before it reaches the database", async () => {
    for (const sql of [
      "SELECT set_config('app.merchant_id', '" +
        "00000000-0000-4000-8000-000000000002" +
        "', true)",
      "SELECT * FROM public.payments",
      "DELETE FROM payments",
    ]) {
      const response = await ask(sql);
      expect(response.statusCode).toBe(422);
      expect(response.json().error.code).toBe("query_not_allowed");
    }
  });

  test("a query that cannot run says so without its detail", async () => {
    const response = await ask("SELECT no_such_column FROM payments");

    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe("query_failed");
    expect(response.body).not.toContain("no_such_column");
  });

  test("at most 200 rows come back, and the answer says there were more", async () => {
    // Five payments to the fourth power is 625 rows, more than 200.
    await addPayment(mine, 4000);
    await addPayment(mine, 5000);
    const response = await ask("SELECT a.id FROM payments a, payments b, payments c, payments d");

    expect(response.json().data.rows).toHaveLength(200);
    expect(response.json().data.truncated).toBe(true);
  });
});

describe("behind the guard: what the database alone allows the reports role", () => {
  test("it cannot read a table, only the views", async () => {
    await expect(unguarded("SELECT * FROM public.payments")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(unguarded("SELECT * FROM public.memberships")).rejects.toMatchObject({
      code: "42501",
    });
  });

  test("it cannot write, even through a view", async () => {
    await expect(
      unguarded("SELECT 1 FROM (DELETE FROM reports.payments RETURNING 1) x"),
    ).rejects.toThrow();
    await expect(
      withTransaction(env.appPool, async (client) => {
        await setMerchantScope(client, mine.id);
        await runReportQuery(client, "SELECT 1");
        await client.query("UPDATE reports.payments SET status = 'paid'");
      }),
    ).rejects.toMatchObject({ code: "42501" });
    // And the transaction is read-only, should a grant ever be added by mistake.
    await expect(
      withTransaction(env.appPool, async (client) => {
        await setMerchantScope(client, mine.id);
        await runReportQuery(client, "SELECT 1");
        await client.query("RESET ROLE");
        await client.query("UPDATE public.payments SET description = 'x' WHERE false");
      }),
    ).rejects.toMatchObject({ code: "25006" });
  });

  test("the views show the merchant the transaction names, and nothing without one", async () => {
    const theirsSeen = await unguarded("SELECT count(*) FROM payments", theirs.id);
    expect(theirsSeen.rows).toEqual([["2"]]);
    const none = await withTransaction(env.appPool, (client) =>
      runReportQuery(client, "SELECT count(*) FROM payments"),
    );
    expect(none.rows).toEqual([["0"]]);
  });

  test("a slow query is stopped after two seconds", async () => {
    await expect(unguarded("SELECT pg_sleep(3)")).rejects.toMatchObject({ code: "57014" });
  });

  test("the views leave out what a report does not need", async () => {
    const result = await unguarded("SELECT * FROM payments LIMIT 1");

    expect(result.columns).toEqual([
      "id",
      "status",
      "amount_minor",
      "currency",
      "description",
      "created_at",
      "updated_at",
    ]);
  });
});
