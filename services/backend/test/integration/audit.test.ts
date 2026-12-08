import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  createTestEnvironment,
  type TestEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";
import { adminInMerchant } from "./flows.ts";

let env: TestEnvironment;
let shop: TestMerchant;
let elsewhere: TestMerchant;
let owner: TestUser;
let admin: TestUser;
let developer: TestUser;
let analyst: TestUser;
let support: TestUser;

interface Seed {
  readonly action: string;
  readonly target: string | null;
  readonly detail: Record<string, unknown>;
  readonly at: string;
  readonly trace: string | null;
}

// Oldest first. The log answers newest first, so every expectation is read backwards.
const SEEDS: readonly Seed[] = [
  {
    action: "team.role_changed",
    target: randomUUID(),
    detail: { from: "developer", to: "support" },
    at: "2026-11-01T10:00:00Z",
    trace: "req_one",
  },
  {
    action: "refund.requested",
    target: randomUUID(),
    detail: { payment_id: randomUUID(), amount_minor: 500, reason: "duplicate" },
    at: "2026-11-02T10:00:00Z",
    trace: "req_two",
  },
  {
    action: "team.member_removed",
    target: randomUUID(),
    detail: { role: "analyst" },
    at: "2026-11-03T10:00:00Z",
    trace: "req_three",
  },
  {
    action: "account.erased",
    target: null,
    detail: {},
    at: "2026-11-04T10:00:00Z",
    trace: null,
  },
  {
    action: "team.role_changed",
    target: randomUUID(),
    detail: { from: "support", to: "analyst" },
    at: "2026-11-05T10:00:00Z",
    trace: "req_five",
  },
];

async function seed(merchant: TestMerchant, actor: TestUser, row: Seed): Promise<void> {
  await adminInMerchant(
    env,
    merchant.id,
    `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, detail, trace_id, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [merchant.id, actor.id, row.action, row.target, JSON.stringify(row.detail), row.trace, row.at],
  );
}

/** A cursor as a client could make one by hand: base64url of [time, id]. */
function cursorOf(time: string, id: string): string {
  return Buffer.from(JSON.stringify([time, id])).toString("base64url");
}

interface Entry {
  id: string;
  actor_user_id: string;
  action: string;
  target: string | null;
  detail: Record<string, unknown>;
  trace_id: string | null;
  occurred_at: string;
}

async function read(user: TestUser, query = "", merchant: TestMerchant = shop) {
  const headers = { ...(await user.headers()), "x-merchant-id": merchant.id };
  const response = await env.app.inject({ method: "GET", url: `/v1/audit${query}`, headers });
  const body = response.json();
  return {
    status: response.statusCode,
    entries: (response.statusCode === 200 ? body.data : []) as Entry[],
    nextCursor: (response.statusCode === 200 ? body.next_cursor : null) as string | null,
    body,
  };
}

beforeAll(async () => {
  env = await createTestEnvironment();
  shop = await env.createMerchant();
  elsewhere = await env.createMerchant();
  [owner, admin, developer, analyst, support] = [
    await env.createUser(),
    await env.createUser(),
    await env.createUser(),
    await env.createUser(),
    await env.createUser(),
  ];
  await env.addMember(shop, owner, "owner");
  await env.addMember(shop, admin, "admin");
  await env.addMember(shop, developer, "developer");
  await env.addMember(shop, analyst, "analyst");
  await env.addMember(shop, support, "support");
  // The same person is an owner of another merchant too, and acted there.
  await env.addMember(elsewhere, owner, "owner");
  for (const row of SEEDS) {
    await seed(shop, owner, row);
  }
  await seed(elsewhere, owner, {
    action: "team.role_changed",
    target: randomUUID(),
    detail: { from: "admin", to: "analyst" },
    at: "2026-11-06T10:00:00Z",
    trace: "req_elsewhere",
  });
});

afterAll(async () => {
  await env.close();
});

describe("reading the audit log", () => {
  test("an owner reads every entry of the merchant, newest first, with what each says", async () => {
    const result = await read(owner);

    expect(result.status).toBe(200);
    expect(result.entries.map((entry) => entry.action)).toEqual([
      "team.role_changed",
      "account.erased",
      "team.member_removed",
      "refund.requested",
      "team.role_changed",
    ]);
    expect(result.entries[0]).toEqual({
      id: expect.stringMatching(/^\d+$/),
      actor_user_id: owner.id,
      action: "team.role_changed",
      target: SEEDS[4]?.target,
      detail: { from: "support", to: "analyst" },
      trace_id: "req_five",
      occurred_at: "2026-11-05T10:00:00.000Z",
    });
    expect(result.entries[1]).toMatchObject({ target: null, trace_id: null, detail: {} });
  });

  test("an admin reads it too", async () => {
    expect((await read(admin)).entries).toHaveLength(5);
  });

  test.each([
    ["a developer", () => developer],
    ["an analyst", () => analyst],
    ["a support member", () => support],
  ])("%s is refused", async (_label, who) => {
    const result = await read(who());

    expect(result.status).toBe(403);
    expect(result.entries).toEqual([]);
  });

  test("a person with no merchant, or a stranger to this one, gets nothing", async () => {
    const stranger = await env.createUser();

    const noMerchant = await env.app.inject({
      method: "GET",
      url: "/v1/audit",
      headers: await stranger.headers(),
    });
    const notTheirs = await read(stranger);

    expect(noMerchant.statusCode).toBe(403);
    expect(notTheirs.status).toBe(404);
  });

  test("never shows another merchant's entries, even those of the same person", async () => {
    const mine = await read(owner);
    const theirs = await read(owner, "", elsewhere);

    expect(mine.entries.every((entry) => entry.trace_id !== "req_elsewhere")).toBe(true);
    expect(theirs.entries.map((entry) => entry.trace_id)).toEqual(["req_elsewhere"]);
  });
});

describe("walking the audit log", () => {
  test("pages keep the order and show each entry once", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor === null ? "?limit=2" : `?limit=2&cursor=${cursor}`;
      const page = await read(owner, query);
      seen.push(...page.entries.map((entry) => entry.trace_id ?? "none"));
      cursor = page.nextCursor;
    } while (cursor !== null);

    expect(seen).toEqual(["req_five", "none", "req_three", "req_two", "req_one"]);
  });

  test.each([
    ["a cursor that was tampered with", "?cursor=bm90LWEtY3Vyc29y"],
    [
      "a cursor with a day that does not exist",
      `?cursor=${cursorOf("2026-02-30T00:00:00.000000", "1")}`,
    ],
    ["a cursor with year 0000", `?cursor=${cursorOf("0000-01-01T00:00:00.000000", "1")}`],
    [
      "a cursor with an id past bigint",
      `?cursor=${cursorOf("2026-11-01T00:00:00.000000", "9999999999999999999")}`,
    ],
    ["a page size above the limit", "?limit=1000"],
    ["a page size of nothing", "?limit=0"],
  ])("refuses %s", async (_label, query) => {
    expect((await read(owner, query)).status).toBe(400);
  });
});

describe("walking entries that share a moment", () => {
  // Written in one transaction, entries share the moment (now() is the start of it); and two
  // can differ by a microsecond. Oldest first, so the log answers t5 first.
  const MOMENTS = [
    ["t1", "2026-11-10T10:00:00.000000Z"],
    ["t2", "2026-11-10T10:00:00.000000Z"],
    ["t3", "2026-11-10T10:00:00.000000Z"],
    ["t4", "2026-11-10T10:00:00.000001Z"],
    ["t5", "2026-11-10T10:00:00.000002Z"],
  ] as const;

  test.each([1, 2, 3])("with pages of %i each entry shows once, newest first", async (limit) => {
    const tied = await env.createMerchant();
    await env.addMember(tied, owner, "owner");
    for (const [trace, at] of MOMENTS) {
      await seed(tied, owner, {
        action: "team.role_changed",
        target: null,
        detail: {},
        at,
        trace,
      });
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string =
        cursor === null ? `?limit=${limit}` : `?limit=${limit}&cursor=${cursor}`;
      const page = await read(owner, query, tied);
      seen.push(...page.entries.map((entry) => entry.trace_id ?? "none"));
      cursor = page.nextCursor;
    } while (cursor !== null);

    // The microsecond is what orders t4 and t5; the id is what orders t1, t2 and t3.
    expect(seen).toEqual(["t5", "t4", "t3", "t2", "t1"]);
  });
});

describe("filtering the audit log", () => {
  test("by action", async () => {
    const result = await read(owner, "?action=team.role_changed");

    expect(result.entries.map((entry) => entry.trace_id)).toEqual(["req_five", "req_one"]);
  });

  test("a longer dotted action, with digits, is a shape too, and finds nothing", async () => {
    const result = await read(owner, "?action=payment.refund_2.requested");

    expect(result.status).toBe(200);
    expect(result.entries).toEqual([]);
  });

  test("an action nobody wrote is an empty list, not an error", async () => {
    const result = await read(owner, "?action=nothing.here");

    expect(result.status).toBe(200);
    expect(result.entries).toEqual([]);
  });

  test.each([
    ["an action that is not in the shape of one", "?action=Bad%20Action"],
    ["an action far too long", `?action=${"a".repeat(120)}.x`],
    ["a field that is not a filter", `?actor_user_id=${randomUUID()}`],
    ["the merchant named in the query", `?merchant_id=${randomUUID()}`],
  ])("refuses %s", async (_label, query) => {
    expect((await read(owner, query)).status).toBe(400);
  });
});

describe("what really gets written shows up", () => {
  test("a role change made through the API is in the log, with who did it to whom", async () => {
    const target = await env.createUser();
    await env.addMember(shop, target, "developer");
    const NOW = new Date();
    // The owner belongs to two merchants, so the request says which one it is for.
    const headers = {
      ...(await owner.headers({ aal: "aal2", totpAt: new Date(NOW.getTime() - 60_000) })),
      "x-merchant-id": shop.id,
    };

    const change = await env.app.inject({
      method: "PATCH",
      url: `/v1/team/${target.id}`,
      headers,
      payload: { role: "analyst" },
    });
    const result = await read(owner, "?action=team.role_changed&limit=1");

    expect(change.statusCode).toBe(200);
    expect(result.entries[0]).toMatchObject({
      actor_user_id: owner.id,
      target: target.id,
      detail: { from: "developer", to: "analyst" },
    });
  });
});
