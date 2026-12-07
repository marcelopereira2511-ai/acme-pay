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
let other: TestMerchant;
let analyst: TestUser;

interface Seed {
  readonly label: string;
  readonly status: "created" | "open" | "expired";
  readonly description: string;
  readonly createdAt: string;
  readonly providerId: string | null;
}

// Oldest first. The list answers newest first, so every expectation is read backwards.
const SEEDS: readonly Seed[] = [
  {
    label: "A",
    status: "created",
    description: "Order 1001 coffee",
    createdAt: "2026-11-01T10:00:00Z",
    providerId: null,
  },
  {
    label: "B",
    status: "open",
    description: "Order 1002 tea",
    createdAt: "2026-11-02T10:00:00Z",
    providerId: "cs_test_alpha111",
  },
  {
    label: "C",
    status: "expired",
    description: "Order 1003 100% cotton shirt",
    createdAt: "2026-11-03T10:00:00Z",
    providerId: null,
  },
  {
    label: "D",
    status: "open",
    description: "Order 1004_special",
    createdAt: "2026-11-04T10:00:00Z",
    providerId: "cs_test_beta222",
  },
  {
    label: "E",
    status: "created",
    description: "Sample order",
    createdAt: "2026-11-05T10:00:00Z",
    providerId: null,
  },
];

const idOf = new Map<string, string>();
const labelOf = new Map<string, string>();

async function seed(merchant: TestMerchant, row: Seed): Promise<string> {
  const result = await adminInMerchant(
    env,
    merchant.id,
    `INSERT INTO payments (merchant_id, amount_minor, currency, description, status,
                           provider_payment_id, created_at)
     VALUES ($1, 1000, 'EUR', $2, $3, $4, $5)
     RETURNING id`,
    [merchant.id, row.description, row.status, row.providerId, row.createdAt],
  );
  const id: string | undefined = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error("the payment was not inserted");
  }
  return id;
}

async function list(query: string): Promise<{ status: number; labels: string[]; body: unknown }> {
  const response = await env.app.inject({
    method: "GET",
    url: `/v1/payments${query}`,
    headers: await analyst.headers(),
  });
  const body = response.json();
  const labels =
    response.statusCode === 200
      ? body.data.map((payment: { id: string }) => labelOf.get(payment.id) ?? "?")
      : [];
  return { status: response.statusCode, labels, body };
}

beforeAll(async () => {
  env = await createTestEnvironment();
  shop = await env.createMerchant();
  other = await env.createMerchant();
  analyst = await env.createUser();
  await env.addMember(shop, analyst, "analyst");
  for (const row of SEEDS) {
    const id = await seed(shop, row);
    idOf.set(row.label, id);
    labelOf.set(id, row.label);
  }
  // Another merchant's payment that every search below would match if it could be seen.
  await seed(other, {
    label: "X",
    status: "open",
    description: "Order 9999 coffee 100% tea",
    createdAt: "2026-11-03T12:00:00Z",
    providerId: "cs_test_alpha999",
  });
});

afterAll(async () => {
  await env.close();
});

describe("filtering the payment list by status", () => {
  test("one status", async () => {
    expect((await list("?status=open")).labels).toEqual(["D", "B"]);
  });

  test("several statuses, newest first", async () => {
    expect((await list("?status=open,expired")).labels).toEqual(["D", "C", "B"]);
  });

  test.each([
    ["an unknown status", "?status=bogus"],
    ["an empty one", "?status="],
    ["one unknown among known", "?status=open,bogus"],
    ["a status given twice", "?status=open,open"],
  ])("refuses %s", async (_label, query) => {
    const result = await list(query);

    expect(result.status).toBe(400);
  });
});

describe("searching the payment list", () => {
  test("by a word of the description, whatever its case", async () => {
    expect((await list("?q=COFFEE")).labels).toEqual(["A"]);
  });

  test("by the start of the payment id", async () => {
    const prefix = idOf.get("B")?.slice(0, 8);

    expect((await list(`?q=${prefix}`)).labels).toEqual(["B"]);
  });

  test("by the start of the provider's id, and not by the middle of it", async () => {
    expect((await list("?q=cs_test_alpha")).labels).toEqual(["B"]);
    expect((await list("?q=alpha111")).labels).toEqual([]);
  });

  test("treats % and _ as the characters they are", async () => {
    // As a wildcard, "%" would match every payment, and "_" any character.
    expect((await list("?q=100%25")).labels).toEqual(["C"]);
    expect((await list("?q=%25")).labels).toEqual(["C"]);
    expect((await list("?q=Order%20100_")).labels).toEqual([]);
    expect((await list("?q=1004_")).labels).toEqual(["D"]);
  });

  test("treats a backslash as a backslash", async () => {
    expect((await list("?q=%5C")).labels).toEqual([]);
  });

  test("takes an attempt at injecting SQL for the text it is", async () => {
    const result = await list(`?q=${encodeURIComponent("' OR 1=1 --")}`);

    expect(result.status).toBe(200);
    expect(result.labels).toEqual([]);
  });

  test.each([
    ["a blank search", "?q=%20%20"],
    ["a search that is far too long", `?q=${"a".repeat(101)}`],
  ])("refuses %s", async (_label, query) => {
    expect((await list(query)).status).toBe(400);
  });
});

describe("filtering the payment list by date", () => {
  test("from is inclusive and before is exclusive", async () => {
    const both = await list(
      "?created_from=2026-11-02T10:00:00Z&created_before=2026-11-04T10:00:00Z",
    );

    expect(both.labels).toEqual(["C", "B"]);
  });

  test("a range with only one end", async () => {
    expect((await list("?created_from=2026-11-04T00:00:00Z")).labels).toEqual(["E", "D"]);
    expect((await list("?created_before=2026-11-02T00:00:00Z")).labels).toEqual(["A"]);
  });

  test("a range that ends before it starts is empty, not an error", async () => {
    const result = await list(
      "?created_from=2026-11-05T00:00:00Z&created_before=2026-11-01T00:00:00Z",
    );

    expect(result.status).toBe(200);
    expect(result.labels).toEqual([]);
  });

  test.each([
    ["a date with no time zone", "?created_from=2026-11-02T10:00:00"],
    ["something that is not a date", "?created_from=yesterday"],
    ["an impossible date", "?created_before=2026-13-45T00:00:00Z"],
  ])("refuses %s", async (_label, query) => {
    expect((await list(query)).status).toBe(400);
  });
});

describe("filters together", () => {
  test("every filter must match", async () => {
    const result = await list("?status=open&q=tea&created_from=2026-11-01T00:00:00Z");

    expect(result.labels).toEqual(["B"]);
  });

  test("pages keep the filters, walking each match once", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string =
        cursor === null
          ? "?status=open,created&limit=2"
          : `?status=open,created&limit=2&cursor=${cursor}`;
      const result = await list(query);
      seen.push(...result.labels);
      cursor = (result.body as { next_cursor: string | null }).next_cursor;
    } while (cursor !== null);

    expect(seen).toEqual(["E", "D", "B", "A"]);
  });

  test("never shows another merchant's payments, whatever is searched", async () => {
    expect((await list("?q=coffee")).labels).toEqual(["A"]);
    expect((await list("?q=cs_test_alpha")).labels).toEqual(["B"]);
    expect((await list("?status=open")).labels).toEqual(["D", "B"]);
  });

  test("a field that is not a filter is an error, not ignored", async () => {
    const result = await list(`?merchant_id=${other.id}`);

    expect(result.status).toBe(400);
  });
});
