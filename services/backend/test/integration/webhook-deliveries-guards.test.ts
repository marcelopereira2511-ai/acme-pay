import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from "vitest";
import { setMerchantScope, withTransaction } from "../../src/db/tenant.ts";
import { type DeliveryOptions, deliverWebhooks } from "../../src/worker/deliveries.ts";
import {
  createEventsEnvironment,
  DELIVERY_MAX_ATTEMPTS,
  type EventsEnvironment,
  type TestMerchant,
  WEBHOOK_SIGNING_KEY,
} from "./fixtures.ts";

// What keeps outbound webhooks (ADR 0041) honest when something unexpected happens or a role asks
// for more than it should: the database's own limits on endpoints and deliveries, and the worker's
// run when a receiver, a key or the database misbehaves. The main paths are in
// webhook-deliveries.test.ts.

let env: EventsEnvironment;
let receiver: Server;
let receiverUrl: string;
let received: { id: string | undefined; at: Date }[] = [];
let answer: (response: ServerResponse, path: string | undefined) => void = (response) =>
  response.writeHead(200).end();

beforeAll(async () => {
  env = await createEventsEnvironment();
  receiver = createServer((request: IncomingMessage, response: ServerResponse) => {
    request.resume();
    request.on("end", () => {
      void (async () => {
        // The database's clock at the moment the receiver got the request.
        const clock = await env.systemPool.query<{ now: Date }>("SELECT clock_timestamp() AS now");
        received.push({
          id: request.headers["webhook-id"] as string | undefined,
          at: clock.rows[0]?.now ?? new Date(0),
        });
        answer(response, request.url);
      })();
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
});
afterAll(async () => {
  receiver.closeAllConnections();
  await new Promise((resolve) => receiver.close(resolve));
  await env.close();
});
beforeEach(async () => {
  answer = (response) => response.writeHead(200).end();
  await drain();
  received = [];
});

/** Runs the worker until nothing is due, so that what an earlier test left is not counted here. */
async function drain(): Promise<void> {
  for (let run = 0; run < 6; run += 1) {
    const summary = await env.runDeliveries();
    if (summary.delivered + summary.retried + summary.failed === 0) {
      return;
    }
  }
}

function runWith(
  overrides: Partial<DeliveryOptions>,
  log?: (detail: Record<string, unknown>, message: string) => void,
) {
  return deliverWebhooks(
    env.systemPool,
    {
      limit: 100,
      maxAttempts: DELIVERY_MAX_ATTEMPTS,
      retryBaseSeconds: 0,
      runBudgetMs: 60_000,
      concurrency: 1,
      signingKey: WEBHOOK_SIGNING_KEY,
      sender: { timeoutMs: 2000, allowInsecureLocal: true },
      ...overrides,
    },
    log,
  );
}

interface Shop {
  readonly merchant: TestMerchant;
}

async function createShop(): Promise<Shop> {
  const merchant = await env.createMerchant();
  const developer = await env.createUser();
  await env.addMember(merchant, developer, "developer");
  return { merchant };
}

async function addEndpoint(shop: Shop, url = `${receiverUrl}/hook`): Promise<string> {
  const row = await env.admin.query<{ id: string }>(
    "INSERT INTO webhook_endpoints (merchant_id, url) VALUES ($1, $2) RETURNING id",
    [shop.merchant.id, url],
  );
  return row.rows[0]?.id ?? "";
}

async function asApp<Result>(
  merchantId: string,
  work: (client: pg.PoolClient) => Promise<Result>,
): Promise<Result> {
  return withTransaction(env.appPool, async (client) => {
    await setMerchantScope(client, merchantId);
    return work(client);
  });
}

async function asSystem<Result>(work: (client: pg.PoolClient) => Promise<Result>): Promise<Result> {
  return withTransaction(env.systemPool, work);
}

/** A test send for an endpoint, made the way the API makes one: the id of the delivery. */
async function testSend(shop: Shop, endpoint: string): Promise<string> {
  const row = await asApp(shop.merchant.id, (client) =>
    client.query<{ id: string }>("SELECT send_test_webhook($1) AS id", [endpoint]),
  );
  return row.rows[0]?.id ?? "";
}

interface Row {
  status: string;
  attempts: number;
  last_status: number | null;
  last_failure: string | null;
  next_attempt_at: Date;
  delivered_at: Date | null;
}

async function rowOf(id: string): Promise<Row> {
  const result = await env.admin.query<Row>(
    `SELECT status, attempts, last_status, last_failure, next_attempt_at, delivered_at
     FROM webhook_deliveries WHERE id = $1`,
    [id],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error("no such delivery");
  }
  return row;
}

async function aged(endpoint: string, status: string, days: number): Promise<string> {
  const row = await env.admin.query<{ id: string }>(
    `INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body, status, created_at)
     SELECT merchant_id, id, 'x', '{}', $2, now() - make_interval(days => $3)
     FROM webhook_endpoints WHERE id = $1
     RETURNING id`,
    [endpoint, status, days],
  );
  return row.rows[0]?.id ?? "";
}

describe("how the tables are made", () => {
  test("both force row-level security, so the owner is held to the policies too", async () => {
    const result = await env.admin.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
         AND relname IN ('webhook_endpoints', 'webhook_deliveries')`,
    );

    expect(result.rowCount).toBe(2);
    expect(result.rows.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(true);
  });

  test("the functions that write for the caller run as the owner and fix their search path", async () => {
    const result = await env.admin.query<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[] | null;
    }>(
      `SELECT proname, prosecdef, proconfig FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace
         AND proname IN ('enqueue_webhook_deliveries', 'send_test_webhook', 'resend_webhook_delivery')`,
    );

    expect(result.rowCount).toBe(3);
    for (const row of result.rows) {
      expect(row.prosecdef, row.proname).toBe(true);
      expect(row.proconfig, row.proname).toContain("search_path=pg_catalog, pg_temp");
    }
  });

  test("the triggers that run as the caller fix their search path too", async () => {
    const result = await env.admin.query<{ proname: string; proconfig: string[] | null }>(
      `SELECT proname, proconfig FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace
         AND proname IN ('webhook_endpoints_limit', 'webhook_endpoints_secret_version',
                         'webhook_deliveries_guard')`,
    );

    expect(result.rowCount).toBe(3);
    for (const row of result.rows) {
      expect(row.proconfig, row.proname).toContain("search_path=pg_catalog, pg_temp");
    }
  });

  test("the table's owner has the policies the owner-run functions need, for a migrator that is not a superuser", async () => {
    const result = await env.admin.query<{ tablename: string; cmd: string }>(
      `SELECT p.tablename, p.cmd FROM pg_policies p
       JOIN pg_class c ON c.relname = p.tablename AND c.relnamespace = 'public'::regnamespace
       JOIN pg_roles o ON o.oid = c.relowner
       WHERE p.schemaname = 'public' AND p.tablename IN ('webhook_endpoints', 'webhook_deliveries')
         AND o.rolname = ANY (p.roles)
       ORDER BY 1, 2`,
    );

    expect(result.rows).toEqual([
      { tablename: "webhook_deliveries", cmd: "INSERT" },
      { tablename: "webhook_deliveries", cmd: "SELECT" },
      { tablename: "webhook_endpoints", cmd: "SELECT" },
      { tablename: "webhook_endpoints", cmd: "UPDATE" },
    ]);
  });

  test("a delivery's status is one of three words, and its last status a real HTTP one", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);

    await expect(
      env.admin.query(
        "INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body, status) VALUES ($1, $2, 'x', '{}', 'delivering')",
        [shop.merchant.id, endpoint],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    for (const status of [99, 600, 999]) {
      await expect(
        env.admin.query(
          "INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body, last_status) VALUES ($1, $2, 'x', '{}', $3)",
          [shop.merchant.id, endpoint, status],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    }
  });

  test("an event is delivered once to an endpoint; tests and resends, which have no event, are many", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const insert = (event: number | null) =>
      env.admin.query(
        "INSERT INTO webhook_deliveries (merchant_id, endpoint_id, outbox_event_id, event_type, body) VALUES ($1, $2, $3, 'x', '{}')",
        [shop.merchant.id, endpoint, event],
      );

    await insert(987_654_321);
    await expect(insert(987_654_321)).rejects.toMatchObject({ code: "23505" });
    await insert(null);
    await insert(null);
  });
});

describe("an endpoint's secret", () => {
  test("is made at version 1 whatever the writer asks, and the API role cannot ask", async () => {
    const shop = await createShop();

    const made = await env.admin.query<{ secret_version: number }>(
      "INSERT INTO webhook_endpoints (merchant_id, url, secret_version) VALUES ($1, $2, 7) RETURNING secret_version",
      [shop.merchant.id, `${receiverUrl}/x`],
    );
    await expect(
      asApp(shop.merchant.id, (client) =>
        client.query(
          "INSERT INTO webhook_endpoints (merchant_id, url, secret_version) VALUES ($1, $2, 5)",
          [shop.merchant.id, `${receiverUrl}/y`],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });

    expect(made.rows[0]?.secret_version).toBe(1);
  });

  test("goes up one at a time and never back, so a retired secret cannot come back", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const set = (version: number) =>
      env.admin.query("UPDATE webhook_endpoints SET secret_version = $2 WHERE id = $1", [
        endpoint,
        version,
      ]);

    await set(2);
    await set(2);
    await expect(set(1)).rejects.toMatchObject({ code: "WE422" });
    await expect(set(4)).rejects.toMatchObject({ code: "WE422" });
    await set(3);
  });
});

describe("what each role sees and does when it asks for more", () => {
  test("with no condition at all, the API role's update and delete still reach only its own merchant", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const mine = await addEndpoint(shop);
    const theirs = await addEndpoint(stranger);

    await asApp(shop.merchant.id, (client) =>
      client.query("UPDATE webhook_endpoints SET enabled = false"),
    );
    const afterUpdate = await env.admin.query<{ id: string; enabled: boolean }>(
      "SELECT id, enabled FROM webhook_endpoints WHERE id = ANY ($1)",
      [[mine, theirs]],
    );
    await asApp(shop.merchant.id, (client) => client.query("DELETE FROM webhook_endpoints"));
    const afterDelete = await env.admin.query<{ id: string }>(
      "SELECT id FROM webhook_endpoints WHERE id = ANY ($1)",
      [[mine, theirs]],
    );

    expect(afterUpdate.rows.find((row) => row.id === mine)?.enabled).toBe(false);
    expect(afterUpdate.rows.find((row) => row.id === theirs)?.enabled).toBe(true);
    expect(afterDelete.rows.map((row) => row.id)).toEqual([theirs]);
  });

  test("the worker's role does not read when an endpoint was made", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);

    await expect(
      asSystem((client) =>
        client.query("SELECT created_at FROM webhook_endpoints WHERE id = $1", [endpoint]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  test("the worker's role cannot delete a delivery that is still pending, however old", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const oldPending = await aged(endpoint, "pending", 90);

    const result = await asSystem((client) =>
      client.query("DELETE FROM webhook_deliveries WHERE id = $1", [oldPending]),
    );
    await env.admin.query("DELETE FROM webhook_deliveries WHERE id = $1", [oldPending]);

    expect(result.rowCount).toBe(0);
  });

  test("the worker's role cannot change a delivery that is finished", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const delivered = await aged(endpoint, "delivered", 1);
    const failed = await aged(endpoint, "failed", 1);

    const result = await asSystem((client) =>
      client.query(
        "UPDATE webhook_deliveries SET status = 'pending', attempts = 0 WHERE id = ANY ($1)",
        [[delivered, failed]],
      ),
    );

    expect(result.rowCount).toBe(0);
    expect((await rowOf(delivered)).status).toBe("delivered");
    expect((await rowOf(failed)).status).toBe("failed");
  });

  test("the functions that write for the caller are the API role's alone", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const delivery = await aged(endpoint, "failed", 1);

    await expect(
      asSystem((client) => client.query("SELECT send_test_webhook($1)", [endpoint])),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      asSystem((client) => client.query("SELECT resend_webhook_delivery($1)", [delivery])),
    ).rejects.toMatchObject({ code: "42501" });
  });

  test("a resend with no merchant selected finds nothing", async () => {
    await expect(
      withTransaction(env.appPool, (client) =>
        client.query("SELECT resend_webhook_delivery($1)", [
          "00000000-0000-4000-8000-000000000000",
        ]),
      ),
    ).rejects.toMatchObject({ code: "WD404" });
  });
});

describe("the times of a delivery are the database's, not the worker's", () => {
  test("the worker cannot write when a delivery was delivered", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const id = await testSend(shop, endpoint);

    await expect(
      asSystem((client) =>
        client.query("UPDATE webhook_deliveries SET delivered_at = '1970-01-01' WHERE id = $1", [
          id,
        ]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await drain();
  });

  test("the database stamps the moment a delivery becomes delivered", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const id = await testSend(shop, endpoint);

    const before = await env.systemPool.query<{ now: Date }>("SELECT clock_timestamp() AS now");
    await asSystem((client) =>
      client.query("UPDATE webhook_deliveries SET status = 'delivered' WHERE id = $1", [id]),
    );
    const after = await env.systemPool.query<{ now: Date }>("SELECT clock_timestamp() AS now");
    const row = await rowOf(id);

    expect(row.delivered_at?.getTime()).toBeGreaterThanOrEqual(before.rows[0]?.now.getTime() ?? 0);
    expect(row.delivered_at?.getTime()).toBeLessThanOrEqual(after.rows[0]?.now.getTime() ?? 0);
  });

  test.each([
    ["infinity", "an attempt that is never made"],
    ["-infinity", "a delivery that is always first"],
  ])(
    "a next attempt of %s is brought back to within a day behind and an hour ahead (%s)",
    async (value) => {
      const shop = await createShop();
      const endpoint = await addEndpoint(shop);
      const id = await testSend(shop, endpoint);

      await asSystem((client) =>
        client.query(
          "UPDATE webhook_deliveries SET next_attempt_at = $2::timestamptz WHERE id = $1",
          [id, value],
        ),
      );
      const bounded = await env.admin.query<{ ok: boolean }>(
        `SELECT next_attempt_at BETWEEN clock_timestamp() - interval '1 day 1 minute'
                                  AND clock_timestamp() + interval '1 hour 1 minute' AS ok
       FROM webhook_deliveries WHERE id = $1`,
        [id],
      );
      await env.admin.query("DELETE FROM webhook_deliveries WHERE id = $1", [id]);

      expect(bounded.rows[0]?.ok).toBe(true);
    },
  );

  test("a delivery is stamped after the request was made, not at the start of the transaction", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const delivered = await testSend(shop, endpoint);
    await runWith({});
    const first = await rowOf(delivered);

    const failing = await testSend(shop, endpoint);
    answer = (response) => response.writeHead(500).end();
    await runWith({});
    const second = await rowOf(failing);

    const sentAt = (id: string) => received.find((seen) => seen.id === id)?.at.getTime() ?? 0;
    expect(first.delivered_at?.getTime()).toBeGreaterThanOrEqual(sentAt(delivered));
    expect(second.next_attempt_at.getTime()).toBeGreaterThanOrEqual(sentAt(failing));
  });
});

describe("a run of the worker when something is wrong", () => {
  test.each([600, 999])(
    "a receiver that answers %i is a failure that stores no status",
    async (code) => {
      const shop = await createShop();
      const endpoint = await addEndpoint(shop);
      const first = await testSend(shop, endpoint);
      const second = await testSend(shop, endpoint);
      answer = (response) => response.writeHead(code).end();

      const summary = await runWith({});

      expect(summary.retried).toBe(2);
      for (const id of [first, second]) {
        expect(await rowOf(id)).toMatchObject({
          status: "pending",
          attempts: 1,
          last_status: null,
          last_failure: "http_status",
        });
      }
      await drain();
    },
  );

  test("a delivery whose outcome cannot be written is set down as an internal failure, and the run goes on", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const good = await testSend(shop, endpoint);
    const poisoned = (
      await env.admin.query<{ id: string }>(
        `INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body, next_attempt_at)
         VALUES ($1, $2, 'x', '{"poison":true}', now() - interval '1 minute') RETURNING id`,
        [shop.merchant.id, endpoint],
      )
    ).rows[0]?.id as string;
    await env.admin.query(
      `CREATE FUNCTION poison_the_outcome() RETURNS trigger LANGUAGE plpgsql AS
       $$ BEGIN RAISE EXCEPTION 'the outcome cannot be written'; END $$`,
    );
    await env.admin.query(
      `CREATE TRIGGER poison_the_outcome BEFORE UPDATE ON webhook_deliveries
       FOR EACH ROW WHEN (OLD.body = '{"poison":true}' AND NEW.last_failure IS DISTINCT FROM 'internal')
       EXECUTE FUNCTION poison_the_outcome()`,
    );
    const logged: { detail: Record<string, unknown>; message: string }[] = [];
    try {
      answer = (response) => response.writeHead(500).end();
      const summary = await runWith({}, (detail, message) => logged.push({ detail, message }));

      expect(summary).toMatchObject({ retried: 2, delivered: 0, failed: 0 });
      expect(await rowOf(poisoned)).toMatchObject({
        status: "pending",
        attempts: 1,
        last_status: null,
        last_failure: "internal",
      });
      expect(await rowOf(good)).toMatchObject({ attempts: 1, last_failure: "http_status" });
      expect(logged).toHaveLength(1);
      expect(Object.keys(logged[0]?.detail ?? {})).not.toContain("body");
    } finally {
      await env.admin.query("DROP TRIGGER poison_the_outcome ON webhook_deliveries");
      await env.admin.query("DROP FUNCTION poison_the_outcome()");
      await env.admin.query("DELETE FROM webhook_deliveries WHERE id = ANY ($1)", [
        [good, poisoned],
      ]);
    }
  });

  test("a key that cannot sign is a failure of ours: nothing is sent, nothing is called delivered", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const id = await testSend(shop, endpoint);
    const logged: { detail: Record<string, unknown>; message: string }[] = [];

    const summary = await runWith({ signingKey: "too short" }, (detail, message) =>
      logged.push({ detail, message }),
    );

    expect(summary).toMatchObject({ delivered: 0, retried: 1, failed: 0 });
    expect(await rowOf(id)).toMatchObject({
      status: "pending",
      attempts: 1,
      last_status: null,
      last_failure: "internal",
    });
    expect(received.map((seen) => seen.id)).not.toContain(id);
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged)).not.toContain("too short");
    await drain();
  });

  test("a failed attempt waits, and the wait doubles with every attempt", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const id = await testSend(shop, endpoint);
    answer = (response) => response.writeHead(500).end();
    const wait = async () =>
      Number(
        (
          await env.admin.query<{ seconds: string }>(
            "SELECT extract(epoch FROM next_attempt_at - clock_timestamp())::text AS seconds FROM webhook_deliveries WHERE id = $1",
            [id],
          )
        ).rows[0]?.seconds,
      );

    await runWith({ retryBaseSeconds: 60 });
    const first = await wait();
    const again = await runWith({ retryBaseSeconds: 60 });
    await env.admin.query(
      "UPDATE webhook_deliveries SET next_attempt_at = now() - interval '1 second' WHERE id = $1",
      [id],
    );
    await runWith({ retryBaseSeconds: 60 });
    const second = await wait();

    expect(first).toBeGreaterThan(50);
    expect(first).toBeLessThanOrEqual(60);
    // Not due again at once: the second run, straight after, sent nothing.
    expect(again).toMatchObject({ delivered: 0, retried: 0, failed: 0 });
    expect(second).toBeGreaterThan(110);
    expect(second).toBeLessThanOrEqual(120);
    await env.admin.query("DELETE FROM webhook_deliveries WHERE id = $1", [id]);
  });

  test("it sends the oldest first and no more than the limit", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const ids = [
      await testSend(shop, endpoint),
      await testSend(shop, endpoint),
      await testSend(shop, endpoint),
    ];
    // Made in this order, due in the reverse one: the last made is the oldest due.
    for (const [index, id] of ids.entries()) {
      await env.admin.query(
        "UPDATE webhook_deliveries SET next_attempt_at = now() - make_interval(mins => $2) WHERE id = $1",
        [id, index + 1],
      );
    }

    const summary = await runWith({ limit: 2 });

    expect(summary.delivered).toBe(2);
    expect(received.map((seen) => seen.id)).toEqual([ids[2], ids[1]]);
    expect((await rowOf(ids[0] as string)).status).toBe("pending");
    await drain();
  });

  test("it stops starting new sends once its time is used up", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    for (let n = 0; n < 4; n += 1) {
      await testSend(shop, endpoint);
    }
    answer = (response) => {
      setTimeout(() => response.writeHead(200).end(), 150);
    };

    const summary = await runWith({ runBudgetMs: 100 });

    expect(summary.delivered).toBeGreaterThanOrEqual(1);
    expect(summary.delivered).toBeLessThan(4);
    answer = (response) => response.writeHead(200).end();
    await drain();
  });

  test("a delivery another worker is sending is skipped, not waited for", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const locked = await testSend(shop, endpoint);
    const free = await testSend(shop, endpoint);
    await env.admin.query(
      "UPDATE webhook_deliveries SET next_attempt_at = now() - interval '2 minutes' WHERE id = $1",
      [locked],
    );
    await env.admin.query(
      "UPDATE webhook_deliveries SET next_attempt_at = now() - interval '1 minute' WHERE id = $1",
      [free],
    );

    await env.admin.query("BEGIN");
    let outcome: "done" | "stuck" = "stuck";
    try {
      await env.admin.query("SELECT 1 FROM webhook_deliveries WHERE id = $1 FOR UPDATE", [locked]);
      const run = runWith({}).then((summary) => {
        outcome = "done";
        return summary;
      });
      await Promise.race([run, new Promise((resolve) => setTimeout(resolve, 5000))]);
      expect(outcome).toBe("done");
      expect(received.map((seen) => seen.id)).toEqual([free]);
    } finally {
      await env.admin.query("COMMIT");
    }
    await drain();
  }, 20_000);
});

describe("five endpoints at most, even for two people adding at the same moment", () => {
  test("the second waits for the first, then sees five", async () => {
    const shop = await createShop();
    for (let n = 0; n < 4; n += 1) {
      await addEndpoint(shop, `${receiverUrl}/${n}`);
    }

    await env.admin.query("BEGIN");
    let waiter: Promise<unknown> | undefined;
    try {
      // The merchant's turn is taken, as an insert in the middle of its work would take it.
      await env.admin.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 2))", [
        shop.merchant.id,
      ]);
      waiter = asApp(shop.merchant.id, (client) =>
        client.query("INSERT INTO webhook_endpoints (merchant_id, url) VALUES ($1, $2)", [
          shop.merchant.id,
          `${receiverUrl}/waiting`,
        ]),
      ).catch((error: unknown) => error);
      let waiting = false;
      for (let attempt = 0; attempt < 100 && !waiting; attempt += 1) {
        await env.admin.query("SELECT pg_stat_clear_snapshot()");
        const seen = await env.admin.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE wait_event = 'advisory' AND datname = current_database()
             AND query ILIKE 'INSERT INTO webhook_endpoints%'`,
        );
        waiting = (seen.rowCount ?? 0) >= 1;
        if (!waiting) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
      expect(waiting).toBe(true);
      await env.admin.query("INSERT INTO webhook_endpoints (merchant_id, url) VALUES ($1, $2)", [
        shop.merchant.id,
        `${receiverUrl}/fifth`,
      ]);
    } finally {
      await env.admin.query("COMMIT");
    }

    expect(await waiter).toMatchObject({ code: "WE409" });
    const count = await env.admin.query("SELECT 1 FROM webhook_endpoints WHERE merchant_id = $1", [
      shop.merchant.id,
    ]);
    expect(count.rowCount).toBe(5);
  });
});

describe("a test or a resend cannot pile up", () => {
  test("an endpoint with a hundred deliveries still waiting takes no more of either", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const delivery = await aged(endpoint, "failed", 1);
    await env.admin.query(
      `INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body, next_attempt_at)
       SELECT merchant_id, id, 'x', '{}', now() + interval '1 hour'
       FROM webhook_endpoints, generate_series(1, 100) WHERE id = $1`,
      [endpoint],
    );

    await expect(testSend(shop, endpoint)).rejects.toMatchObject({ code: "WD409" });
    await expect(
      asApp(shop.merchant.id, (client) =>
        client.query("SELECT resend_webhook_delivery($1)", [delivery]),
      ),
    ).rejects.toMatchObject({ code: "WD409" });
    await env.admin.query("DELETE FROM webhook_deliveries WHERE endpoint_id = $1", [endpoint]);
    // Once they are gone it works again.
    await aged(endpoint, "failed", 1);
    expect(await testSend(shop, endpoint)).toEqual(expect.any(String));
    await drain();
  });
});

describe("a receiver that does not answer cannot hold up the others", () => {
  test("an endpoint that timed out is left alone for the rest of the run, and the ones behind it are sent", async () => {
    const shop = await createShop();
    const hanging = await addEndpoint(shop, `${receiverUrl}/hang`);
    const healthy = await addEndpoint(shop, `${receiverUrl}/ok`);
    const stuck = [
      await testSend(shop, hanging),
      await testSend(shop, hanging),
      await testSend(shop, hanging),
    ];
    const fine = await testSend(shop, healthy);
    // The hanging endpoint's deliveries are the oldest.
    await env.admin.query(
      "UPDATE webhook_deliveries SET next_attempt_at = now() - interval '5 minutes' WHERE endpoint_id = $1",
      [hanging],
    );
    answer = (response, path) => {
      if (path !== "/hang") {
        response.writeHead(200).end();
      }
    };

    const summary = await runWith({});

    expect(received.map((seen) => seen.id)).toContain(fine);
    expect(received.filter((seen) => stuck.includes(seen.id as string))).toHaveLength(1);
    expect(summary).toMatchObject({ delivered: 1, retried: 1 });
    await env.admin.query("DELETE FROM webhook_deliveries WHERE endpoint_id = $1", [hanging]);
  }, 20_000);

  test("several sends at once: slow receivers are waited for together, not one after another", async () => {
    const shop = await createShop();
    const ids: string[] = [];
    for (let n = 0; n < 3; n += 1) {
      ids.push(await testSend(shop, await addEndpoint(shop, `${receiverUrl}/slow${n}`)));
    }
    answer = (response) => {
      setTimeout(() => response.writeHead(200).end(), 400);
    };

    const started = Date.now();
    const summary = await runWith({ concurrency: 3 });
    const elapsed = Date.now() - started;

    expect(summary.delivered).toBe(3);
    expect(elapsed).toBeLessThan(1100);
    for (const id of ids) {
      expect((await rowOf(id)).status).toBe("delivered");
    }
  }, 20_000);

  test("a run with several lanes still sends no more than its limit, and nothing twice", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const ids: string[] = [];
    for (let n = 0; n < 6; n += 1) {
      ids.push(await testSend(shop, endpoint));
    }

    const summary = await runWith({ concurrency: 3, limit: 4 });

    expect(summary.delivered).toBe(4);
    const seen = received.map((request) => request.id);
    expect(new Set(seen).size).toBe(seen.length);
    await drain();
  });
});

describe("what the database refuses cannot make an accepted delivery a failure", () => {
  async function withPoison(condition: string, work: () => Promise<void>): Promise<void> {
    await env.admin.query(
      `CREATE FUNCTION poison_the_outcome() RETURNS trigger LANGUAGE plpgsql AS
       $$ BEGIN RAISE EXCEPTION 'the outcome cannot be written'; END $$`,
    );
    await env.admin.query(
      `CREATE TRIGGER poison_the_outcome BEFORE UPDATE ON webhook_deliveries
       FOR EACH ROW WHEN (${condition}) EXECUTE FUNCTION poison_the_outcome()`,
    );
    try {
      await work();
    } finally {
      await env.admin.query("DROP TRIGGER poison_the_outcome ON webhook_deliveries");
      await env.admin.query("DROP FUNCTION poison_the_outcome()");
    }
  }

  test("if only the status cannot be written, the delivery is still recorded as delivered", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const id = (
      await env.admin.query<{ id: string }>(
        `INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body, next_attempt_at)
         VALUES ($1, $2, 'x', '{"poison":"status"}', now() - interval '1 minute') RETURNING id`,
        [shop.merchant.id, endpoint],
      )
    ).rows[0]?.id as string;
    const logged: unknown[] = [];

    await withPoison(
      `OLD.body = '{"poison":"status"}' AND NEW.last_status IS NOT NULL`,
      async () => {
        const summary = await runWith({}, (detail) => logged.push(detail));

        expect(summary).toMatchObject({ delivered: 1, retried: 0, failed: 0 });
      },
    );

    expect(await rowOf(id)).toMatchObject({
      status: "delivered",
      attempts: 1,
      last_status: null,
      last_failure: null,
    });
    expect(logged).toHaveLength(1);
    await env.admin.query("DELETE FROM webhook_deliveries WHERE id = $1", [id]);
  });
});

describe("writing an event never fails because of its webhooks", () => {
  async function secondAdmin(): Promise<pg.Client> {
    const name = (await env.admin.query<{ n: string }>("SELECT current_database() AS n")).rows[0]
      ?.n;
    const url = new URL(inject("adminDatabaseUrl"));
    url.pathname = `/${name}`;
    const client = new pg.Client({ connectionString: url.toString() });
    await client.connect();
    return client;
  }

  const writeEvent = `INSERT INTO outbox_events (merchant_id, event_type, aggregate_type, aggregate_id, payload)
                      VALUES ($1, 'payment.paid', 'payment', gen_random_uuid(), $2::jsonb)`;

  test("an endpoint deleted at the moment of the event does not roll the event back, and the others still hear it", async () => {
    const shop = await createShop();
    const doomed = await addEndpoint(shop, `${receiverUrl}/doomed`);
    const kept = await addEndpoint(shop, `${receiverUrl}/kept`);
    const second = await secondAdmin();
    const deleter = await env.appPool.connect();
    let outcome: unknown;
    try {
      await deleter.query("BEGIN");
      await setMerchantScope(deleter, shop.merchant.id);
      await deleter.query("DELETE FROM webhook_endpoints WHERE id = $1", [doomed]);
      const writing = second
        .query(writeEvent, [shop.merchant.id, JSON.stringify({ merchant_id: shop.merchant.id })])
        .then(
          () => "written",
          (error: unknown) => error,
        );
      let waiting = false;
      for (let attempt = 0; attempt < 100 && !waiting; attempt += 1) {
        await env.admin.query("SELECT pg_stat_clear_snapshot()");
        const seen = await env.admin.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE wait_event_type = 'Lock' AND datname = current_database()
             AND query ILIKE 'INSERT INTO outbox_events%'`,
        );
        waiting = (seen.rowCount ?? 0) >= 1;
        if (!waiting) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
      expect(waiting).toBe(true);
      await deleter.query("COMMIT");
      outcome = await writing;
    } finally {
      deleter.release();
      await second.end();
    }

    expect(outcome).toBe("written");
    const forDoomed = await env.admin.query(
      "SELECT 1 FROM webhook_deliveries WHERE endpoint_id = $1",
      [doomed],
    );
    const forKept = await env.admin.query(
      "SELECT 1 FROM webhook_deliveries WHERE endpoint_id = $1",
      [kept],
    );
    expect(forDoomed.rowCount).toBe(0);
    expect(forKept.rowCount).toBe(1);
    await drain();
  }, 20_000);

  test("a fan-out that fails for any other reason is a warning, and the event is written", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    await env.admin.query(
      "ALTER TABLE webhook_deliveries ADD CONSTRAINT refuse_every_delivery CHECK (false) NOT VALID",
    );
    try {
      await env.admin.query(writeEvent, [
        shop.merchant.id,
        JSON.stringify({ merchant_id: shop.merchant.id }),
      ]);
    } finally {
      await env.admin.query("ALTER TABLE webhook_deliveries DROP CONSTRAINT refuse_every_delivery");
    }

    const event = await env.admin.query("SELECT 1 FROM outbox_events WHERE merchant_id = $1", [
      shop.merchant.id,
    ]);
    const deliveries = await env.admin.query(
      "SELECT 1 FROM webhook_deliveries WHERE endpoint_id = $1",
      [endpoint],
    );
    expect(event.rowCount).toBe(1);
    expect(deliveries.rowCount).toBe(0);
  });
});
