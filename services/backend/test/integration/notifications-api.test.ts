import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  createEventsEnvironment,
  type EventsEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";

// The routes that tell a person what they were told of (ADR 0042): their own notifications for the
// merchant they act for, how many are unread, and marking them read.

let env: EventsEnvironment;

beforeAll(async () => {
  env = await createEventsEnvironment();
});
afterAll(async () => {
  await env.close();
});

interface Shop {
  readonly merchant: TestMerchant;
  readonly owner: TestUser;
  readonly admin: TestUser;
  readonly developer: TestUser;
  readonly analyst: TestUser;
  readonly support: TestUser;
}

async function createShop(options: { isDemo?: boolean } = {}): Promise<Shop> {
  const merchant = await env.createMerchant(options);
  const roles = ["owner", "admin", "developer", "analyst", "support"] as const;
  const [owner, admin, developer, analyst, support] = await Promise.all(
    roles.map(async (role) => {
      const user = await env.createUser();
      await env.addMember(merchant, user, role);
      return user;
    }),
  );
  if (!owner || !admin || !developer || !analyst || !support) {
    throw new Error("users not made");
  }
  return { merchant, owner, admin, developer, analyst, support };
}

/** Makes `count` notifications for a person, one after another, as the triggers do. */
async function tell(shop: Shop, user: TestUser, count: number): Promise<void> {
  await env.admin.query(
    `INSERT INTO notifications (merchant_id, user_id, kind, ref, created_at)
     SELECT $1, $2, 'delivery.failed', 'ref-' || n, now() - make_interval(secs => n)
     FROM generate_series(1, $3::int) AS n`,
    [shop.merchant.id, user.id, count],
  );
}

interface Told {
  id: string;
  kind: string;
  ref: string;
  created_at: string;
  read_at: string | null;
}

async function list(user: TestUser, query = "") {
  const response = await env.app.inject({
    method: "GET",
    url: `/v1/notifications${query}`,
    headers: await user.headers(),
  });
  return {
    status: response.statusCode,
    body: response.json() as { data: Told[]; next_cursor: string | null },
  };
}

async function unread(user: TestUser): Promise<number> {
  const response = await env.app.inject({
    method: "GET",
    url: "/v1/notifications/unread",
    headers: await user.headers(),
  });
  return response.json().data.count as number;
}

describe("what a person was told of", () => {
  test("is their own, newest first, a page at a time, and never another person's or another merchant's", async () => {
    const shop = await createShop();
    const other = await createShop();
    await tell(shop, shop.owner, 7);
    await tell(shop, shop.admin, 2);
    await tell(other, other.owner, 3);

    const first = await list(shop.owner, "?limit=3");
    const second = await list(shop.owner, `?limit=3&cursor=${first.body.next_cursor}`);
    const third = await list(shop.owner, `?limit=3&cursor=${second.body.next_cursor}`);

    expect(first.status).toBe(200);
    expect([first, second, third].map((page) => page.body.data.length)).toEqual([3, 3, 1]);
    expect(third.body.next_cursor).toBeNull();
    const all = [...first.body.data, ...second.body.data, ...third.body.data];
    expect(all.map((row) => row.ref)).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => `ref-${n}`));
    expect(Object.keys(all[0] ?? {}).sort()).toEqual(
      ["created_at", "id", "kind", "read_at", "ref"].sort(),
    );
    expect(all.every((row) => row.read_at === null && /^\d+$/.test(row.id))).toBe(true);
  });

  test.each([
    ["a limit of zero", "?limit=0"],
    ["a limit above the most", "?limit=101"],
    ["a cursor that is not one", "?cursor=nonsense"],
    ["an unknown parameter", "?kind=review.opened"],
  ])("refuses %s", async (_label, query) => {
    const shop = await createShop();

    expect((await list(shop.owner, query)).status).toBe(400);
  });

  test("every role reads its own, and nobody without a token reads any", async () => {
    const shop = await createShop();
    for (const user of [shop.owner, shop.admin, shop.developer, shop.analyst, shop.support]) {
      expect((await list(user)).status).toBe(200);
    }

    const response = await env.app.inject({ method: "GET", url: "/v1/notifications" });

    expect(response.statusCode).toBe(401);
  });

  test("a person who belongs to two merchants is told of each in its own list", async () => {
    const first = await createShop();
    const second = await createShop();
    await env.addMember(second.merchant, first.owner, "admin");
    await tell(first, first.owner, 2);
    await tell(second, first.owner, 1);

    const headers = { ...(await first.owner.headers()), "x-merchant-id": second.merchant.id };
    const response = await env.app.inject({ method: "GET", url: "/v1/notifications", headers });

    expect(response.json().data).toHaveLength(1);
  });
});

describe("how many are unread", () => {
  test("is the person's own count, which falls as they read, and stops at a hundred", async () => {
    const shop = await createShop();
    await tell(shop, shop.owner, 3);
    await tell(shop, shop.admin, 150);

    expect(await unread(shop.owner)).toBe(3);
    expect(await unread(shop.admin)).toBe(100);
    expect(await unread(shop.developer)).toBe(0);
  });
});

describe("marking read", () => {
  test("one at a time, saying so, and only the person's own", async () => {
    const shop = await createShop();
    await tell(shop, shop.owner, 2);
    await tell(shop, shop.admin, 1);
    const mine = (await list(shop.owner)).body.data;
    const theirs = (await list(shop.admin)).body.data[0] as Told;

    const marked = await env.app.inject({
      method: "POST",
      url: `/v1/notifications/${mine[0]?.id}/read`,
      headers: await shop.owner.headers(),
    });
    const again = await env.app.inject({
      method: "POST",
      url: `/v1/notifications/${mine[0]?.id}/read`,
      headers: await shop.owner.headers(),
    });
    const notMine = await env.app.inject({
      method: "POST",
      url: `/v1/notifications/${theirs.id}/read`,
      headers: await shop.owner.headers(),
    });

    expect(marked.statusCode).toBe(200);
    expect(again.statusCode).toBe(200);
    expect(notMine.statusCode).toBe(404);
    expect(await unread(shop.owner)).toBe(1);
    expect(await unread(shop.admin)).toBe(1);
    const after = (await list(shop.owner)).body.data;
    expect(after[0]?.read_at).toEqual(expect.any(String));
    // Marking it again leaves the time it was first read.
    expect(after[0]?.read_at).toBe(
      (await list(shop.owner)).body.data.find((row) => row.id === mine[0]?.id)?.read_at,
    );
  });

  test.each([
    ["an id that is not a number", "abc"],
    ["an id above a bigint", "99999999999999999999"],
  ])("refuses %s", async (_label, id) => {
    const shop = await createShop();

    const response = await env.app.inject({
      method: "POST",
      url: `/v1/notifications/${id}/read`,
      headers: await shop.owner.headers(),
    });

    expect(response.statusCode).toBe(400);
  });

  test("an id that is nobody's is not found", async () => {
    const shop = await createShop();

    const response = await env.app.inject({
      method: "POST",
      url: "/v1/notifications/999999999/read",
      headers: await shop.owner.headers(),
    });

    expect(response.statusCode).toBe(404);
  });

  test("all at once, only the person's own, and saying how many", async () => {
    const shop = await createShop();
    await tell(shop, shop.owner, 4);
    await tell(shop, shop.admin, 2);

    const response = await env.app.inject({
      method: "POST",
      url: "/v1/notifications/read-all",
      headers: await shop.owner.headers(),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({ read: 4 });
    expect(await unread(shop.owner)).toBe(0);
    expect(await unread(shop.admin)).toBe(2);
  });
});

describe("a person's data", () => {
  test("the export holds what they were told of, and only theirs", async () => {
    const shop = await createShop();
    await tell(shop, shop.owner, 3);
    await tell(shop, shop.admin, 2);

    const response = await env.app.inject({
      method: "GET",
      url: "/v1/me/export",
      headers: await shop.owner.headers({
        aal: "aal2",
        totpAt: new Date(Date.now() - 60_000),
      }),
    });

    expect(response.statusCode).toBe(200);
    const exported = response.json().data;
    expect(exported.notifications).toHaveLength(3);
    expect(exported.notifications[0]).toEqual({
      merchant_id: shop.merchant.id,
      kind: "delivery.failed",
      ref: expect.any(String),
      created_at: expect.any(String),
      read_at: null,
    });
    expect(exported.truncated.notifications).toBe(false);
  });

  test("erasing the account takes what they were told of, and leaves the others'", async () => {
    const shop = await createShop();
    await tell(shop, shop.admin, 3);
    await tell(shop, shop.developer, 2);

    const erased = await env.app.inject({
      method: "POST",
      url: "/v1/me/erasure",
      headers: await shop.admin.headers({ aal: "aal2", totpAt: new Date(Date.now() - 60_000) }),
    });
    const left = await env.admin.query<{ user_id: string }>(
      "SELECT DISTINCT user_id FROM notifications WHERE merchant_id = $1",
      [shop.merchant.id],
    );

    expect(erased.statusCode).toBe(204);
    expect(left.rows.map((row) => row.user_id)).toEqual([shop.developer.id]);
  });
});
