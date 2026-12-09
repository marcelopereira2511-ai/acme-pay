import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { setMerchantScope, withTransaction } from "../../src/db/tenant.ts";
import { deriveSigningSecret, signWebhook } from "../../src/deliveries/signing.ts";
import {
  createEventsEnvironment,
  DELIVERY_MAX_ATTEMPTS,
  type EventsEnvironment,
  type TestMerchant,
  type TestUser,
  WEBHOOK_SIGNING_KEY,
} from "./fixtures.ts";
import { createPaidPayment } from "./flows.ts";

// Outbound webhooks (ADR 0041): an event of a merchant becomes one delivery for each of its
// enabled endpoints, in the transaction that wrote the event; the worker signs and sends it, and
// records what came of it. Each role can do only what it needs, and a delivery is never made
// by the API role except through the two functions that write the row for the caller.

let env: EventsEnvironment;
let receiver: Server;
let receiverUrl: string;
let received: { headers: IncomingMessage["headers"]; body: string; path: string | undefined }[] =
  [];
let answer: (response: ServerResponse) => void = (response) => response.writeHead(200).end();

beforeAll(async () => {
  env = await createEventsEnvironment();
  receiver = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
        path: request.url,
      });
      answer(response);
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
  // What an earlier test left to send is sent now, so that it is not counted by this one.
  await env.runDeliveries();
  received = [];
});

interface Shop {
  readonly merchant: TestMerchant;
  readonly developer: TestUser;
}

async function createShop(): Promise<Shop> {
  const merchant = await env.createMerchant();
  const developer = await env.createUser();
  await env.addMember(merchant, developer, "developer");
  return { merchant, developer };
}

async function addEndpoint(
  shop: Shop,
  url = `${receiverUrl}/hook`,
  enabled = true,
): Promise<string> {
  const row = await env.admin.query<{ id: string }>(
    "INSERT INTO webhook_endpoints (merchant_id, url, enabled) VALUES ($1, $2, $3) RETURNING id",
    [shop.merchant.id, url, enabled],
  );
  return row.rows[0]?.id ?? "";
}

interface Delivery {
  id: string;
  endpoint_id: string;
  outbox_event_id: string | null;
  event_type: string;
  body: string;
  status: string;
  attempts: number;
  last_status: number | null;
  last_failure: string | null;
  resent_from: string | null;
}

async function deliveriesOf(endpointId: string): Promise<Delivery[]> {
  const result = await env.admin.query<Delivery>(
    `SELECT id, endpoint_id, outbox_event_id::text, event_type, body, status, attempts,
            last_status, last_failure, resent_from
     FROM webhook_deliveries WHERE endpoint_id = $1 ORDER BY created_at, id`,
    [endpointId],
  );
  return result.rows;
}

/** Everything a merchant's payment did, as its endpoint was told of it. */
async function payOnce(shop: Shop): Promise<void> {
  await createPaidPayment(env, shop.developer);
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

describe("an event becomes a delivery for each enabled endpoint of its merchant", () => {
  test("one for each event, with the body that will be signed", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);

    await payOnce(shop);
    const deliveries = await deliveriesOf(endpoint);

    const paid = deliveries.find((delivery) => delivery.event_type === "payment.paid");
    expect(paid).toBeDefined();
    const body = JSON.parse(paid?.body ?? "{}");
    expect(body).toMatchObject({
      id: `evt_${paid?.outbox_event_id}`,
      type: "payment.paid",
      data: { to_status: "paid", currency: "EUR", merchant_id: shop.merchant.id },
    });
    expect(body.created_at).toEqual(expect.any(String));
    // Ids, statuses and amounts: nothing about a customer.
    expect(Object.keys(body.data).sort()).toEqual(
      [
        "amount_minor",
        "currency",
        "from_status",
        "merchant_id",
        "occurred_at",
        "payment_id",
        "source",
        "to_status",
      ].sort(),
    );
    expect(new Set(deliveries.map((delivery) => delivery.outbox_event_id)).size).toBe(
      deliveries.length,
    );
    expect(
      deliveries.every((delivery) => delivery.status === "pending" && delivery.attempts === 0),
    ).toBe(true);
  });

  test("none for an endpoint that is turned off, for another merchant's, or made after the event", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const off = await addEndpoint(shop, `${receiverUrl}/off`, false);
    const theirs = await addEndpoint(stranger);

    await payOnce(shop);
    const later = await addEndpoint(shop, `${receiverUrl}/later`);

    expect(await deliveriesOf(off)).toEqual([]);
    expect(await deliveriesOf(theirs)).toEqual([]);
    expect(await deliveriesOf(later)).toEqual([]);
  });

  test("one for each of several endpoints", async () => {
    const shop = await createShop();
    const first = await addEndpoint(shop, `${receiverUrl}/one`);
    const second = await addEndpoint(shop, `${receiverUrl}/two`);

    await payOnce(shop);

    expect((await deliveriesOf(first)).length).toBeGreaterThan(0);
    expect((await deliveriesOf(first)).map((d) => d.event_type)).toEqual(
      (await deliveriesOf(second)).map((d) => d.event_type),
    );
  });

  test("an event is never written without its deliveries, or the reverse (one transaction)", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);

    await payOnce(shop);

    const orphans = await env.admin.query(
      `SELECT 1 FROM outbox_events e
       WHERE e.merchant_id = $1
         AND NOT EXISTS (SELECT 1 FROM webhook_deliveries d WHERE d.outbox_event_id = e.id AND d.endpoint_id = $2)`,
      [shop.merchant.id, endpoint],
    );
    expect(orphans.rowCount).toBe(0);
  });
});

describe("the worker sends a delivery, signed", () => {
  test("the receiver gets the body and the three headers, and the signature checks out", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    await payOnce(shop);
    const [first] = await deliveriesOf(endpoint);

    const summary = await env.runDeliveries();
    const [done] = await deliveriesOf(endpoint);

    expect(summary.delivered).toBeGreaterThan(0);
    const request = received.find((seen) => seen.headers["webhook-id"] === first?.id);
    expect(request).toBeDefined();
    expect(request?.path).toBe("/hook");
    expect(request?.body).toBe(first?.body);
    const timestamp = Number(request?.headers["webhook-timestamp"]);
    expect(Math.abs(Date.now() / 1000 - timestamp)).toBeLessThan(30);
    const secret = deriveSigningSecret(WEBHOOK_SIGNING_KEY, endpoint, 1);
    expect(request?.headers["webhook-signature"]).toBe(
      signWebhook(secret, first?.id ?? "", timestamp, first?.body ?? ""),
    );
    expect(done).toMatchObject({
      status: "delivered",
      attempts: 1,
      last_status: 200,
      last_failure: null,
    });
  });

  test("a rotated secret signs the next delivery under its new version", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    await env.admin.query("UPDATE webhook_endpoints SET secret_version = 2 WHERE id = $1", [
      endpoint,
    ]);
    await payOnce(shop);
    const [first] = await deliveriesOf(endpoint);

    await env.runDeliveries();

    const request = received.find((seen) => seen.headers["webhook-id"] === first?.id);
    const timestamp = Number(request?.headers["webhook-timestamp"]);
    const v2 = deriveSigningSecret(WEBHOOK_SIGNING_KEY, endpoint, 2);
    const v1 = deriveSigningSecret(WEBHOOK_SIGNING_KEY, endpoint, 1);
    expect(request?.headers["webhook-signature"]).toBe(
      signWebhook(v2, first?.id ?? "", timestamp, first?.body ?? ""),
    );
    expect(request?.headers["webhook-signature"]).not.toBe(
      signWebhook(v1, first?.id ?? "", timestamp, first?.body ?? ""),
    );
  });

  test("a delivery that fails is tried again with the same id, and set aside after the last attempt", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    await payOnce(shop);
    await env.admin.query(
      "DELETE FROM webhook_deliveries WHERE endpoint_id = $1 AND id <> (SELECT id FROM webhook_deliveries WHERE endpoint_id = $1 ORDER BY id LIMIT 1)",
      [endpoint],
    );
    const [only] = await deliveriesOf(endpoint);
    answer = (response) => response.writeHead(500).end("private detail");

    const summaries = [];
    for (let run = 0; run < DELIVERY_MAX_ATTEMPTS; run += 1) {
      summaries.push(await env.runDeliveries());
    }
    const [after] = await deliveriesOf(endpoint);

    expect(summaries[0]).toMatchObject({ delivered: 0, retried: 1, failed: 0 });
    expect(summaries.at(-1)).toMatchObject({ retried: 0, failed: 1 });
    expect(after).toMatchObject({
      status: "failed",
      attempts: DELIVERY_MAX_ATTEMPTS,
      last_status: 500,
      last_failure: "http_status",
    });
    const ids = received.map((seen) => seen.headers["webhook-id"]);
    expect(new Set(ids)).toEqual(new Set([only?.id]));
    expect(ids).toHaveLength(DELIVERY_MAX_ATTEMPTS);
    // Set aside for good: it is not sent again.
    expect(await env.runDeliveries()).toMatchObject({ delivered: 0, retried: 0, failed: 0 });
  });

  test("a receiver that fails then recovers gets the delivery on a later run", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    await payOnce(shop);
    await env.admin.query(
      "DELETE FROM webhook_deliveries WHERE endpoint_id = $1 AND id <> (SELECT id FROM webhook_deliveries WHERE endpoint_id = $1 ORDER BY id LIMIT 1)",
      [endpoint],
    );
    answer = (response) => response.writeHead(503).end();
    await env.runDeliveries();

    answer = (response) => response.writeHead(204).end();
    await env.runDeliveries();
    const [after] = await deliveriesOf(endpoint);

    expect(after).toMatchObject({
      status: "delivered",
      attempts: 2,
      last_status: 204,
      last_failure: null,
    });
  });

  test.each([
    [
      "a receiver that answers with a redirect",
      "redirect",
      (response: ServerResponse) =>
        response.writeHead(302, { location: "http://169.254.169.254/" }).end(),
    ],
  ])("%s is recorded as %s", async (_label, failure, respond) => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    await payOnce(shop);
    answer = respond;

    await env.runDeliveries();
    const [after] = await deliveriesOf(endpoint);

    expect(after?.last_failure).toBe(failure);
  });

  test("an address that cannot be reached and one that is refused are the same word", async () => {
    const shop = await createShop();
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const closedPort = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    const refused = await addEndpoint(shop, "https://10.1.2.3/hook");
    const unreachable = await addEndpoint(shop, `http://127.0.0.1:${closedPort}/hook`);

    await payOnce(shop);
    // An endpoint that cannot be reached is left alone for the rest of a run: a delivery a run.
    for (let run = 0; run < 12; run += 1) {
      await env.runDeliveries();
    }

    const words = new Set([
      ...(await deliveriesOf(refused)).map((delivery) => delivery.last_failure),
      ...(await deliveriesOf(unreachable)).map((delivery) => delivery.last_failure),
    ]);
    expect(words).toEqual(new Set(["unreachable"]));
    expect(received).toHaveLength(0);
  });

  test("a timeout is a word of its own", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    await payOnce(shop);
    answer = () => {
      // Never answers.
    };

    await env.runDeliveries();
    const [after] = await deliveriesOf(endpoint);

    expect(after?.last_failure).toBe("timeout");
  }, 20_000);

  test("an endpoint turned off before the delivery is sent: set aside, and nothing is sent", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    await payOnce(shop);
    await env.admin.query("UPDATE webhook_endpoints SET enabled = false WHERE id = $1", [endpoint]);

    const summary = await env.runDeliveries();
    const deliveries = await deliveriesOf(endpoint);

    expect(summary.failed).toBeGreaterThan(0);
    expect(
      deliveries.every(
        (delivery) => delivery.status === "failed" && delivery.last_failure === "disabled",
      ),
    ).toBe(true);
    expect(received).toHaveLength(0);
  });
});

describe("a test send and a resend", () => {
  test("a test send makes one delivery of its own, for the caller's own endpoint", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);

    const id = await asApp(
      shop.merchant.id,
      async (client) =>
        (await client.query<{ id: string }>("SELECT send_test_webhook($1) AS id", [endpoint]))
          .rows[0]?.id,
    );
    const deliveries = await deliveriesOf(endpoint);

    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      id,
      event_type: "webhook.test",
      outbox_event_id: null,
      status: "pending",
    });
    expect(JSON.parse(deliveries[0]?.body ?? "{}")).toMatchObject({ type: "webhook.test" });
    await env.runDeliveries();
    expect(received.map((seen) => seen.headers["webhook-id"])).toContain(id);
  });

  test("a resend repeats the body of a delivery under a new id, and points at the first", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    await payOnce(shop);
    const [original] = await deliveriesOf(endpoint);

    const id = await asApp(
      shop.merchant.id,
      async (client) =>
        (
          await client.query<{ id: string }>("SELECT resend_webhook_delivery($1) AS id", [
            original?.id,
          ])
        ).rows[0]?.id,
    );
    const copy = (await deliveriesOf(endpoint)).find((delivery) => delivery.id === id);

    expect(copy).toMatchObject({
      resent_from: original?.id,
      body: original?.body,
      event_type: original?.event_type,
      outbox_event_id: null,
      status: "pending",
      attempts: 0,
    });
    expect(id).not.toBe(original?.id);
  });

  test("neither works for another merchant's endpoint or delivery", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const theirs = await addEndpoint(stranger);
    await payOnce(stranger);
    const [theirDelivery] = await deliveriesOf(theirs);

    await expect(
      asApp(shop.merchant.id, (client) => client.query("SELECT send_test_webhook($1)", [theirs])),
    ).rejects.toMatchObject({ code: "WE404" });
    await expect(
      asApp(shop.merchant.id, (client) =>
        client.query("SELECT resend_webhook_delivery($1)", [theirDelivery?.id]),
      ),
    ).rejects.toMatchObject({ code: "WD404" });
    await expect(
      asApp(shop.merchant.id, (client) =>
        client.query("SELECT send_test_webhook($1)", ["00000000-0000-4000-8000-000000000000"]),
      ),
    ).rejects.toMatchObject({ code: "WE404" });
  });

  test("neither works with no merchant selected", async () => {
    await expect(
      withTransaction(env.appPool, (client) =>
        client.query("SELECT send_test_webhook($1)", ["00000000-0000-4000-8000-000000000000"]),
      ),
    ).rejects.toMatchObject({ code: "WE404" });
  });

  test("they are the only way for the API role to make a delivery", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);

    await expect(
      asApp(shop.merchant.id, (client) =>
        client.query(
          "INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body) VALUES ($1, $2, 'x', '{}')",
          [shop.merchant.id, endpoint],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });
});

describe("what each role may do to endpoints", () => {
  test("the API role makes, changes and removes its merchant's endpoints", async () => {
    const shop = await createShop();

    const created = await asApp(shop.merchant.id, (client) =>
      client.query<{ id: string }>(
        "INSERT INTO webhook_endpoints (merchant_id, url) VALUES ($1, $2) RETURNING id",
        [shop.merchant.id, "https://hooks.example.test/in"],
      ),
    );
    const id = created.rows[0]?.id;
    const changed = await asApp(shop.merchant.id, (client) =>
      client.query(
        "UPDATE webhook_endpoints SET url = $2, enabled = false, secret_version = secret_version + 1 WHERE id = $1",
        [id, "https://hooks.example.test/other"],
      ),
    );
    const removed = await asApp(shop.merchant.id, (client) =>
      client.query("DELETE FROM webhook_endpoints WHERE id = $1", [id]),
    );

    expect(changed.rowCount).toBe(1);
    expect(removed.rowCount).toBe(1);
  });

  test("it cannot touch another merchant's endpoints, nor make one for another merchant", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const theirs = await addEndpoint(stranger);

    const seen = await asApp(shop.merchant.id, (client) =>
      client.query("SELECT id FROM webhook_endpoints WHERE id = $1", [theirs]),
    );
    const changed = await asApp(shop.merchant.id, (client) =>
      client.query("UPDATE webhook_endpoints SET enabled = false WHERE id = $1", [theirs]),
    );
    const removed = await asApp(shop.merchant.id, (client) =>
      client.query("DELETE FROM webhook_endpoints WHERE id = $1", [theirs]),
    );

    expect([seen.rowCount, changed.rowCount, removed.rowCount]).toEqual([0, 0, 0]);
    await expect(
      asApp(shop.merchant.id, (client) =>
        client.query("INSERT INTO webhook_endpoints (merchant_id, url) VALUES ($1, $2)", [
          stranger.merchant.id,
          "https://hooks.example.test/x",
        ]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  test.each([
    ["its merchant", "merchant_id = merchant_id"],
    ["when it was made", "created_at = now()"],
    ["its id", "id = gen_random_uuid()"],
  ])("the API role cannot rewrite %s", async (_label, assignment) => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);

    await expect(
      asApp(shop.merchant.id, (client) =>
        client.query(`UPDATE webhook_endpoints SET ${assignment} WHERE id = $1`, [endpoint]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  test.each([
    ["an address that is not http or https", "ftp://hooks.example.test/x"],
    ["an address with a space", "https://hooks.example.test/a b"],
    ["an address that is not an address", "hooks.example.test"],
    ["an address that is too long", `https://hooks.example.test/${"a".repeat(2048)}`],
  ])("the table refuses %s, whoever writes it", async (_label, url) => {
    const shop = await createShop();

    await expect(
      env.admin.query("INSERT INTO webhook_endpoints (merchant_id, url) VALUES ($1, $2)", [
        shop.merchant.id,
        url,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
  });

  test("a merchant has at most five endpoints, and two added at once make one of them wait", async () => {
    const shop = await createShop();
    for (let n = 0; n < 4; n += 1) {
      await addEndpoint(shop, `${receiverUrl}/${n}`);
    }

    const results = await Promise.allSettled([
      env.admin.query("INSERT INTO webhook_endpoints (merchant_id, url) VALUES ($1, $2)", [
        shop.merchant.id,
        `${receiverUrl}/a`,
      ]),
      asApp(shop.merchant.id, (client) =>
        client.query("INSERT INTO webhook_endpoints (merchant_id, url) VALUES ($1, $2)", [
          shop.merchant.id,
          `${receiverUrl}/b`,
        ]),
      ),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const refused = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    expect((refused?.reason as { code?: string } | undefined)?.code).toBe("WE409");
    const count = await env.admin.query("SELECT 1 FROM webhook_endpoints WHERE merchant_id = $1", [
      shop.merchant.id,
    ]);
    expect(count.rowCount).toBe(5);
  });

  test("removing an endpoint removes its deliveries", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    await payOnce(shop);
    expect((await deliveriesOf(endpoint)).length).toBeGreaterThan(0);

    await asApp(shop.merchant.id, (client) =>
      client.query("DELETE FROM webhook_endpoints WHERE id = $1", [endpoint]),
    );

    expect(await deliveriesOf(endpoint)).toEqual([]);
  });

  test("the worker's role reads an endpoint's address and its secret's version, and writes nothing to endpoints", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);

    const read = await asSystem((client) =>
      client.query(
        "SELECT id, merchant_id, url, secret_version, enabled FROM webhook_endpoints WHERE id = $1",
        [endpoint],
      ),
    );

    expect(read.rowCount).toBe(1);
    await expect(
      asSystem((client) =>
        client.query("UPDATE webhook_endpoints SET enabled = false WHERE id = $1", [endpoint]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      asSystem((client) =>
        client.query(
          "INSERT INTO webhook_endpoints (merchant_id, url) VALUES ($1, 'https://x.example.test/')",
          [shop.merchant.id],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      asSystem((client) => client.query("DELETE FROM webhook_endpoints WHERE id = $1", [endpoint])),
    ).rejects.toMatchObject({ code: "42501" });
  });
});

describe("what each role may do to deliveries", () => {
  test("the API role reads its merchant's deliveries and no one else's, and changes none", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const mine = await addEndpoint(shop);
    const theirs = await addEndpoint(stranger);
    await payOnce(shop);
    await payOnce(stranger);

    const seenMine = await asApp(shop.merchant.id, (client) =>
      client.query("SELECT 1 FROM webhook_deliveries WHERE endpoint_id = $1", [mine]),
    );
    const seenTheirs = await asApp(shop.merchant.id, (client) =>
      client.query("SELECT 1 FROM webhook_deliveries WHERE endpoint_id = $1", [theirs]),
    );

    expect(seenMine.rowCount).toBeGreaterThan(0);
    expect(seenTheirs.rowCount).toBe(0);
    await expect(
      asApp(shop.merchant.id, (client) =>
        client.query("UPDATE webhook_deliveries SET status = 'delivered' WHERE endpoint_id = $1", [
          mine,
        ]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      asApp(shop.merchant.id, (client) =>
        client.query("DELETE FROM webhook_deliveries WHERE endpoint_id = $1", [mine]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  test.each([
    ["the body that is signed", "body = '{}'"],
    ["the event type", "event_type = 'payment.paid'"],
    ["the endpoint", "endpoint_id = endpoint_id"],
    ["the merchant", "merchant_id = merchant_id"],
    ["when it was made", "created_at = now()"],
  ])("the worker's role cannot rewrite %s", async (_label, assignment) => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    await payOnce(shop);

    await expect(
      asSystem((client) =>
        client.query(`UPDATE webhook_deliveries SET ${assignment} WHERE endpoint_id = $1`, [
          endpoint,
        ]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  test("the worker's role cannot make a delivery of its own", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);

    await expect(
      asSystem((client) =>
        client.query(
          "INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body) VALUES ($1, $2, 'x', '{}')",
          [shop.merchant.id, endpoint],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  test("a body is at most 8 KB and a failure is one of the known words", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);

    await expect(
      env.admin.query(
        "INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body) VALUES ($1, $2, 'x', $3)",
        [shop.merchant.id, endpoint, "x".repeat(8193)],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      env.admin.query(
        "INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body, last_failure) VALUES ($1, $2, 'x', '{}', 'whatever the receiver said')",
        [shop.merchant.id, endpoint],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  test("a delivery cannot name an endpoint of another merchant", async () => {
    const shop = await createShop();
    const stranger = await createShop();
    const theirs = await addEndpoint(stranger);

    await expect(
      env.admin.query(
        "INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body) VALUES ($1, $2, 'x', '{}')",
        [shop.merchant.id, theirs],
      ),
    ).rejects.toMatchObject({ code: "23503" });
  });
});

describe("retention", () => {
  async function aged(endpoint: string, status: string, days: number): Promise<string> {
    const row = await env.admin.query<{ id: string }>(
      `INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body, status, created_at)
       SELECT merchant_id, id, 'x', '{}', $2, now() - make_interval(days => $3) FROM webhook_endpoints WHERE id = $1
       RETURNING id`,
      [endpoint, status, days],
    );
    return row.rows[0]?.id ?? "";
  }

  test("a delivery that is done and 30 days old is deleted; a young one and a pending one are kept", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const oldDelivered = await aged(endpoint, "delivered", 31);
    const oldFailed = await aged(endpoint, "failed", 31);
    const oldPending = await aged(endpoint, "pending", 90);
    const youngDelivered = await aged(endpoint, "delivered", 29);

    await env.runRetention();
    const left = new Set((await deliveriesOf(endpoint)).map((delivery) => delivery.id));

    expect(left.has(oldDelivered)).toBe(false);
    expect(left.has(oldFailed)).toBe(false);
    expect(left.has(oldPending)).toBe(true);
    expect(left.has(youngDelivered)).toBe(true);
  });

  test("the database refuses to let the worker delete a young delivery, whatever the job asks", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);
    const young = await aged(endpoint, "delivered", 5);

    const result = await asSystem((client) =>
      client.query("DELETE FROM webhook_deliveries WHERE id = $1", [young]),
    );

    expect(result.rowCount).toBe(0);
  });
});
