import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  createEventsEnvironment,
  type EventsEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";
import { adminInMerchant, createPaidPayment, requestRefund } from "./flows.ts";

// The CSV exports (ADR 0038): payments with the list's filters, the ledger, and a reconciliation of
// payments against the ledger and the refunds. Each is a download that holds a merchant's money,
// so who may, how much, what a spreadsheet makes of it and the record it leaves are all tested.

const MAX_ROWS = 4;
const SECOND_MS = 1000;

let env: EventsEnvironment;

beforeAll(async () => {
  env = await createEventsEnvironment({ exportMaxRows: MAX_ROWS });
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

async function createShop(): Promise<Shop> {
  const merchant = await env.createMerchant();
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

/** A payment as a developer makes it, with the description given. Not paid. */
async function makePayment(shop: Shop, description: string, amountMinor = 1050): Promise<string> {
  const response = await env.app.inject({
    method: "POST",
    url: "/v1/payments",
    headers: { ...(await shop.developer.headers()), "idempotency-key": randomUUID() },
    payload: { amount_minor: amountMinor, currency: "EUR", description },
  });
  if (response.statusCode !== 201) {
    throw new Error(`payment not made: ${response.statusCode} ${response.body}`);
  }
  return response.json().data.id as string;
}

async function download(user: TestUser, what: string, query = "") {
  const response = await env.app.inject({
    method: "GET",
    url: `/v1/exports/${what}.csv${query}`,
    headers: await user.headers(),
  });
  return {
    status: response.statusCode,
    body: response.body,
    headers: response.headers,
    json: () => response.json(),
  };
}

/** A small RFC 4180 reader, so the tests read the file as a spreadsheet would. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const body = text.replace(/^\uFEFF/, "");
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (quoted) {
      if (char === '"' && body[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\r" && body[index + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      index += 1;
    } else {
      cell += char;
    }
  }
  return rows;
}

/** The rows as objects keyed by the header. */
function records(csv: string): Record<string, string>[] {
  const [header = [], ...rows] = parseCsv(csv);
  return rows.map((cells) => Object.fromEntries(header.map((name, i) => [name, cells[i] ?? ""])));
}

async function auditEntries(merchantId: string, action: string) {
  const result = await env.admin.query<{ actor_user_id: string; detail: Record<string, unknown> }>(
    "SELECT actor_user_id, detail FROM audit_log WHERE merchant_id = $1 AND action = $2",
    [merchantId, action],
  );
  return result.rows;
}

describe("who may export", () => {
  test.each([
    ["owner", true],
    ["admin", true],
    ["analyst", true],
    ["developer", false],
    ["support", false],
  ] as const)("%s: %s", async (role, allowed) => {
    const shop = await createShop();

    for (const what of ["payments", "ledger", "reconciliation"]) {
      const response = await download(shop[role], what);

      expect(response.status, what).toBe(allowed ? 200 : 403);
    }
  });

  test("a token is needed", async () => {
    const response = await env.app.inject({ method: "GET", url: "/v1/exports/payments.csv" });

    expect(response.statusCode).toBe(401);
  });

  test("a person with no merchant has nothing to export", async () => {
    const lonely = await env.createUser();

    expect((await download(lonely, "payments")).status).toBe(403);
  });
});

describe("the file", () => {
  test("is a CSV download that nothing may keep or sniff, with a byte order mark and CRLF rows", async () => {
    const shop = await createShop();
    await makePayment(shop, "Order 1");

    const response = await download(shop.owner, "payments");

    expect(response.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(String(response.headers["content-disposition"])).toMatch(
      /^attachment; filename="payments-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.body.startsWith("\uFEFF")).toBe(true);
    expect(response.body.endsWith("\r\n")).toBe(true);
  });

  test("a merchant with nothing yet gets the header alone", async () => {
    const shop = await createShop();

    const response = await download(shop.owner, "payments");

    expect(parseCsv(response.body)).toHaveLength(1);
  });
});

describe("the payments file", () => {
  test("holds this merchant's payments only, in whole minor units and ISO dates", async () => {
    const [shop, other] = [await createShop(), await createShop()];
    const mine = await makePayment(shop, "Mine", 1234);
    await makePayment(other, "Theirs");

    const rows = records((await download(shop.analyst, "payments")).body);

    expect(rows.map((row) => row.id)).toEqual([mine]);
    expect(rows[0]).toMatchObject({ amount_minor: "1234", currency: "EUR", description: "Mine" });
    expect(rows[0]?.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  test("applies the list's filters, and holds exactly what the list shows for them", async () => {
    const shop = await createShop();
    await makePayment(shop, "Coffee beans");
    await makePayment(shop, "Tea");
    const paid = await createPaidPayment(env, shop.owner);

    for (const query of [
      "?status=paid",
      "?q=coffee",
      "?status=open,paid",
      "?q=nothing-like-this",
    ]) {
      const exported = records((await download(shop.owner, "payments", query)).body)
        .map((row) => row.id)
        .sort();
      const listed = (
        await env.app.inject({
          method: "GET",
          url: `/v1/payments${query}${query.includes("?") ? "&" : "?"}limit=100`,
          headers: await shop.owner.headers(),
        })
      )
        .json()
        .data.map((payment: { id: string }) => payment.id)
        .sort();

      expect(exported, query).toEqual(listed);
    }
    expect(
      records((await download(shop.owner, "payments", "?status=paid")).body).map((r) => r.id),
    ).toEqual([paid.id]);
  });

  test("applies the date range, which is from inclusive and before exclusive", async () => {
    const shop = await createShop();
    const inserted = await adminInMerchant<{ id: string }>(
      env,
      shop.merchant.id,
      `INSERT INTO payments (merchant_id, amount_minor, currency, description, status, created_at)
       VALUES ($1, 1000, 'EUR', 'Old', 'created', '2026-01-01T10:00:00Z') RETURNING id`,
      [shop.merchant.id],
    );
    const old = inserted.rows[0]?.id;
    const recent = await makePayment(shop, "Recent");

    const before = records(
      (await download(shop.owner, "payments", "?created_before=2026-02-01T00:00:00Z")).body,
    );
    const from = records(
      (await download(shop.owner, "payments", "?created_from=2026-02-01T00:00:00Z")).body,
    );

    expect(before.map((row) => row.id)).toEqual([old]);
    expect(from.map((row) => row.id)).toEqual([recent]);
  });

  test("refuses a filter it does not know, or one that is not valid, as the list does", async () => {
    const shop = await createShop();

    for (const query of ["?merchant_id=x", "?status=nope", "?created_from=yesterday"]) {
      const response = await download(shop.owner, "payments", query);

      expect(response.status, query).toBe(400);
    }
  });

  test("defuses text a spreadsheet would run, and quotes what needs it", async () => {
    const shop = await createShop();
    await makePayment(shop, '=HYPERLINK("http://evil.example","pay")');
    await makePayment(shop, 'Say "hi", then go');

    const response = await download(shop.owner, "payments");
    const rows = records(response.body);

    const descriptions = rows.map((row) => row.description).sort();
    expect(descriptions).toEqual([
      '\'=HYPERLINK("http://evil.example","pay")',
      'Say "hi", then go',
    ]);
    // No cell of the whole file begins as a formula would.
    for (const row of parseCsv(response.body).slice(1)) {
      for (const cell of row) {
        expect(cell).not.toMatch(/^\s*[=+\-@\t\r]/);
      }
    }
  });

  test("refuses to send more rows than the limit, and says to narrow the filters", async () => {
    const shop = await createShop();
    for (let n = 0; n <= MAX_ROWS; n += 1) {
      await makePayment(shop, `Order ${n}`);
    }

    const tooMany = await download(shop.owner, "payments");
    const narrowed = await download(shop.owner, "payments", "?q=Order 0");
    expect(tooMany.status).toBe(422);
    expect(tooMany.json().error.code).toBe("export_too_large");
    expect(narrowed.status).toBe(200);
  });

  test("sends exactly the limit", async () => {
    const shop = await createShop();
    for (let n = 0; n < MAX_ROWS; n += 1) {
      await makePayment(shop, `Order ${n}`);
    }

    const response = await download(shop.owner, "payments");

    expect(response.status).toBe(200);
    expect(records(response.body)).toHaveLength(MAX_ROWS);
  });

  test("is recorded in the audit log, with who asked, the filters and how many rows", async () => {
    const shop = await createShop();
    await makePayment(shop, "Coffee");

    await download(shop.admin, "payments", "?q=coffee&status=open");

    const entries = await auditEntries(shop.merchant.id, "export.payments");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.actor_user_id).toBe(shop.admin.id);
    expect(entries[0]?.detail).toMatchObject({ rows: 1, search_length: 6, status: "open" });
    // The length of what was searched for, never what it was: a search is often a customer's name.
    expect(JSON.stringify(entries[0]?.detail)).not.toContain("coffee");
  });

  test("a refused export leaves no entry", async () => {
    const shop = await createShop();

    await download(shop.support, "payments");
    await download(shop.owner, "payments", "?status=nope");

    expect(await auditEntries(shop.merchant.id, "export.payments")).toHaveLength(0);
  });
});

describe("the ledger file", () => {
  test("lists every entry of the merchant, balanced, with the payment and the kind", async () => {
    const shop = await createShop();
    const payment = await createPaidPayment(env, shop.owner);
    const refund = await requestRefund(env, shop.owner, payment.id, { amount_minor: 300 });
    expect(refund.statusCode).toBeLessThan(300);
    const other = await createShop();
    await createPaidPayment(env, other.owner);

    const rows = records((await download(shop.analyst, "ledger")).body);

    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((row) => row.payment_id))).toEqual(new Set([payment.id]));
    expect(rows.map((row) => row.kind).sort()).toEqual([
      "payment_captured",
      "payment_captured",
      "payment_refunded",
      "payment_refunded",
    ]);
    const signed = rows.reduce(
      (sum, row) => sum + (row.direction === "debit" ? 1 : -1) * Number(row.amount_minor),
      0,
    );
    expect(signed).toBe(0);
    expect(rows[0]).toHaveProperty("account");
  });

  test("applies the date range to the entries", async () => {
    const shop = await createShop();
    await createPaidPayment(env, shop.owner);

    const future = await download(
      shop.owner,
      "ledger",
      `?created_from=${new Date(Date.now() + 3600 * SECOND_MS).toISOString()}`,
    );

    expect(records(future.body)).toHaveLength(0);
  });

  test("is recorded in the audit log", async () => {
    const shop = await createShop();
    await createPaidPayment(env, shop.owner);

    await download(shop.owner, "ledger");

    const entries = await auditEntries(shop.merchant.id, "export.ledger");
    expect(entries[0]?.detail).toMatchObject({ rows: 2 });
  });

  test("refuses more rows than the limit", async () => {
    const shop = await createShop();
    await createPaidPayment(env, shop.owner);
    await createPaidPayment(env, shop.owner);
    await createPaidPayment(env, shop.owner);

    const response = await download(shop.owner, "ledger");

    expect(response.status).toBe(422);
    expect(response.json().error.code).toBe("export_too_large");
  });
});

describe("the reconciliation file", () => {
  test("agrees for a payment that is open, one that is paid and one that is partly refunded", async () => {
    const shop = await createShop();
    const open = await makePayment(shop, "Open");
    const paid = await createPaidPayment(env, shop.owner, 1000);
    const refunded = await createPaidPayment(env, shop.owner, 2000);
    await requestRefund(env, shop.owner, refunded.id, { amount_minor: 500 });

    const rows = records((await download(shop.admin, "reconciliation")).body);
    const byId = Object.fromEntries(rows.map((row) => [row.payment_id, row]));

    expect(byId[open]).toMatchObject({
      status: "open",
      ledger_captured_minor: "0",
      ledger_refunded_minor: "0",
      reconciled: "yes",
    });
    expect(byId[paid.id]).toMatchObject({
      status: "paid",
      amount_minor: "1000",
      ledger_captured_minor: "1000",
      ledger_net_minor: "1000",
      reconciled: "yes",
    });
    expect(byId[refunded.id]).toMatchObject({
      ledger_captured_minor: "2000",
      refunds_succeeded_minor: "500",
      ledger_refunded_minor: "500",
      ledger_net_minor: "1500",
      reconciled: "yes",
    });
  });

  test("says no for a payment whose refunds and ledger do not agree", async () => {
    const shop = await createShop();
    const payment = await createPaidPayment(env, shop.owner, 1000);
    // As the owner of the database, with the table's own triggers switched off for this one
    // transaction: a succeeded refund the ledger never saw, which the database refuses to commit
    // in any other way (and which is why this file can only say "no" for what got past it).
    await env.admin.query("BEGIN");
    try {
      await env.admin.query("SELECT set_config('app.merchant_id', $1, true)", [shop.merchant.id]);
      await env.admin.query("ALTER TABLE refunds DISABLE TRIGGER USER");
      await env.admin.query(
        `INSERT INTO refunds (merchant_id, payment_id, amount_minor, currency, status,
                              provider_refund_id, idempotency_key, created_by)
         VALUES ($1, $2, 200, 'EUR', 'succeeded', $3, $4, $5)`,
        [shop.merchant.id, payment.id, `re_${randomUUID()}`, randomUUID(), shop.owner.id],
      );
      await env.admin.query("ALTER TABLE refunds ENABLE TRIGGER USER");
      await env.admin.query("COMMIT");
    } catch (error) {
      await env.admin.query("ROLLBACK");
      throw error;
    }

    const rows = records((await download(shop.owner, "reconciliation")).body);

    expect(rows[0]).toMatchObject({
      refunds_succeeded_minor: "200",
      ledger_refunded_minor: "0",
      reconciled: "no",
    });
  });

  test("applies the same filters as the list, and is recorded", async () => {
    const shop = await createShop();
    await makePayment(shop, "Coffee");
    await makePayment(shop, "Tea");

    const response = await download(shop.owner, "reconciliation", "?q=coffee");

    expect(records(response.body)).toHaveLength(1);
    expect(
      (await auditEntries(shop.merchant.id, "export.reconciliation"))[0]?.detail,
    ).toMatchObject({ rows: 1, search_length: 6 });
  });
});

describe("what the review of the exports found", () => {
  test("a file over the limit leaves no audit entry either", async () => {
    const shop = await createShop();
    for (let n = 0; n <= MAX_ROWS; n += 1) {
      await makePayment(shop, `Order ${n}`);
    }

    const response = await download(shop.owner, "payments");

    expect(response.status).toBe(422);
    expect(await auditEntries(shop.merchant.id, "export.payments")).toHaveLength(0);
  });

  test("the ledger's range ends before its upper bound, and the lower bound is inclusive", async () => {
    const shop = await createShop();
    await createPaidPayment(env, shop.owner);
    const written = await env.admin.query<{ created_at: Date }>(
      `SELECT min(created_at) AS created_at FROM ledger_entries WHERE merchant_id = $1`,
      [shop.merchant.id],
    );
    const at = written.rows[0]?.created_at.toISOString() ?? "";

    const atTheMoment = await download(shop.owner, "ledger", `?created_from=${at}`);
    const upToTheMoment = await download(shop.owner, "ledger", `?created_before=${at}`);

    expect(records(atTheMoment.body)).toHaveLength(2);
    expect(records(upToTheMoment.body)).toHaveLength(0);
  });

  test("the reconciliation holds this merchant's payments only", async () => {
    const [shop, other] = [await createShop(), await createShop()];
    const mine = await createPaidPayment(env, shop.owner);
    await createPaidPayment(env, other.owner);

    const rows = records((await download(shop.owner, "reconciliation")).body);

    expect(rows.map((row) => row.payment_id)).toEqual([mine.id]);
  });

  test("the payments file holds what the list shows for a range of dates, too", async () => {
    const shop = await createShop();
    await adminInMerchant(
      env,
      shop.merchant.id,
      `INSERT INTO payments (merchant_id, amount_minor, currency, description, status, created_at)
       VALUES ($1, 1000, 'EUR', 'Old', 'created', '2026-01-01T10:00:00Z')`,
      [shop.merchant.id],
    );
    await makePayment(shop, "Recent");
    const query = "?created_before=2026-02-01T00:00:00Z";

    const exported = records((await download(shop.owner, "payments", query)).body).map(
      (row) => row.id,
    );
    const listed = (
      await env.app.inject({
        method: "GET",
        url: `/v1/payments${query}&limit=100`,
        headers: await shop.owner.headers(),
      })
    )
      .json()
      .data.map((payment: { id: string }) => payment.id);

    expect(exported).toHaveLength(1);
    expect(exported).toEqual(listed);
  });

  test("says no for a paid payment the ledger never captured", async () => {
    const shop = await createShop();
    // As the owner of the database, with the table's own triggers off for this one transaction: a
    // payment marked paid with no capture, which the database refuses to commit in any other way.
    await env.admin.query("BEGIN");
    try {
      await env.admin.query("SELECT set_config('app.merchant_id', $1, true)", [shop.merchant.id]);
      await env.admin.query("ALTER TABLE payments DISABLE TRIGGER USER");
      await env.admin.query(
        `INSERT INTO payments (merchant_id, amount_minor, currency, description, status,
                               provider_payment_id)
         VALUES ($1, 700, 'EUR', 'No capture', 'paid', $2)`,
        [shop.merchant.id, `cs_test_${randomUUID()}`],
      );
      await env.admin.query("ALTER TABLE payments ENABLE TRIGGER USER");
      await env.admin.query("COMMIT");
    } catch (error) {
      await env.admin.query("ROLLBACK");
      throw error;
    }

    const rows = records((await download(shop.owner, "reconciliation")).body);

    expect(rows[0]).toMatchObject({ status: "paid", ledger_captured_minor: "0", reconciled: "no" });
  });

  test("a failed payment that somehow has a capture does not reconcile", async () => {
    const shop = await createShop();
    const paid = await createPaidPayment(env, shop.owner);
    await env.admin.query("BEGIN");
    try {
      await env.admin.query("SELECT set_config('app.merchant_id', $1, true)", [shop.merchant.id]);
      await env.admin.query("ALTER TABLE payments DISABLE TRIGGER USER");
      await env.admin.query("UPDATE payments SET status = 'failed' WHERE id = $1", [paid.id]);
      await env.admin.query("ALTER TABLE payments ENABLE TRIGGER USER");
      await env.admin.query("COMMIT");
    } catch (error) {
      await env.admin.query("ROLLBACK");
      throw error;
    }

    const rows = records((await download(shop.owner, "reconciliation")).body);

    expect(rows[0]).toMatchObject({
      status: "failed",
      ledger_captured_minor: "1050",
      reconciled: "no",
    });
  });

  test("the indexes the exports need are there", async () => {
    const result = await env.admin.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
       WHERE indexname IN ('ledger_transactions_payment_idx', 'ledger_entries_merchant_idx')`,
    );

    expect(result.rows.map((row) => row.indexname).sort()).toEqual([
      "ledger_entries_merchant_idx",
      "ledger_transactions_payment_idx",
    ]);
  });
});
