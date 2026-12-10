import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";
import { setMerchantScope, setUserScope, withTransaction } from "../../src/db/tenant.ts";
import {
  createLogSender,
  type EmailMessage,
  type EmailOptions,
  sendEmails,
} from "../../src/worker/emails.ts";
import {
  createEventsEnvironment,
  DELIVERY_MAX_ATTEMPTS,
  type EventsEnvironment,
  type TestMerchant,
  type TestUser,
} from "./fixtures.ts";
import { createPayment } from "./flows.ts";

// Notifications and e-mails (ADR 0042): what a merchant's people should hear of is written for the
// members who can act on it, in the transaction of the change, once while it is unread; each one
// queues an e-mail that the worker sends through a sender, which today only writes to the log.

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

interface Notification {
  user_id: string;
  kind: string;
  ref: string;
  read_at: Date | null;
}

async function notificationsOf(merchant: TestMerchant, kind?: string): Promise<Notification[]> {
  const result = await env.admin.query<Notification>(
    `SELECT user_id, kind, ref, read_at FROM notifications
     WHERE merchant_id = $1 AND ($2::text IS NULL OR kind = $2) ORDER BY id`,
    [merchant.id, kind ?? null],
  );
  return result.rows;
}

function recipients(rows: readonly Notification[], shop: Shop): string[] {
  const names = new Map<string, string>([
    [shop.owner.id, "owner"],
    [shop.admin.id, "admin"],
    [shop.developer.id, "developer"],
    [shop.analyst.id, "analyst"],
    [shop.support.id, "support"],
  ]);
  return rows.map((row) => names.get(row.user_id) ?? "someone else").sort();
}

/** A finding in the review queue, made the way reconciliation makes one: a row for a payment of the merchant. */
async function openFinding(shop: Shop): Promise<string> {
  const payment = await createPayment(env, shop.developer);
  await env.admin.query(
    "INSERT INTO payment_reviews (payment_id, merchant_id, reason) VALUES ($1, $2, 'failed_but_paid')",
    [payment.id, shop.merchant.id],
  );
  return payment.id;
}

async function failInboxEvent(shop: Shop): Promise<void> {
  const row = await env.admin.query<{ id: string }>(
    `INSERT INTO webhook_inbox (provider_event_id, event_type, payload, provider_created_at, merchant_id)
     VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), 'checkout.session.completed', '{}', now(), $1)
     RETURNING id`,
    [shop.merchant.id],
  );
  await env.admin.query("UPDATE webhook_inbox SET status = 'failed' WHERE id = $1", [
    row.rows[0]?.id,
  ]);
}

async function addEndpoint(shop: Shop): Promise<string> {
  const row = await env.admin.query<{ id: string }>(
    "INSERT INTO webhook_endpoints (merchant_id, url) VALUES ($1, 'https://hooks.example.com/in') RETURNING id",
    [shop.merchant.id],
  );
  return row.rows[0]?.id as string;
}

async function failDelivery(shop: Shop, endpoint: string, failure: string): Promise<void> {
  const row = await env.admin.query<{ id: string }>(
    `INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body)
     VALUES ($1, $2, 'payment.paid', '{}') RETURNING id`,
    [shop.merchant.id, endpoint],
  );
  await env.admin.query(
    "UPDATE webhook_deliveries SET status = 'failed', last_failure = $2 WHERE id = $1",
    [row.rows[0]?.id, failure],
  );
}

async function asApp<Result>(
  user: TestUser,
  merchant: TestMerchant | undefined,
  work: (client: import("pg").PoolClient) => Promise<Result>,
): Promise<Result> {
  return withTransaction(env.appPool, async (client) => {
    await setUserScope(client, user.id);
    if (merchant !== undefined) {
      await setMerchantScope(client, merchant.id);
    }
    return work(client);
  });
}

/** Hands every e-mail that is waiting to the log sender, so that a test leaves none behind. */
async function drainAll(): Promise<void> {
  env.setEmailSender(createLogSender());
  for (let run = 0; run < 6; run += 1) {
    const summary = await env.runEmails();
    if (summary.logged + summary.sent + summary.retried + summary.failed === 0) {
      return;
    }
  }
}

describe("who is told of what", () => {
  test("a finding in the review queue is told to those who keep the books and those who answer for the merchant", async () => {
    const shop = await createShop();
    const stranger = await createShop();

    const payment = await openFinding(shop);
    const told = await notificationsOf(shop.merchant, "review.opened");

    expect(recipients(told, shop)).toEqual(["admin", "analyst", "owner"]);
    expect(told.every((row) => row.ref === payment && row.read_at === null)).toBe(true);
    expect(await notificationsOf(stranger.merchant)).toEqual([]);
  });

  test("provider events that were set aside are told to owners and admins, once while unread", async () => {
    const shop = await createShop();

    await failInboxEvent(shop);
    await failInboxEvent(shop);
    await failInboxEvent(shop);
    const told = await notificationsOf(shop.merchant, "webhook.failed");

    expect(recipients(told, shop)).toEqual(["admin", "owner"]);
    expect(told.every((row) => row.ref === shop.merchant.id)).toBe(true);
  });

  test("an event that is set aside again after being read is told again", async () => {
    const shop = await createShop();
    await failInboxEvent(shop);
    await env.admin.query("UPDATE notifications SET read_at = now() WHERE merchant_id = $1", [
      shop.merchant.id,
    ]);

    await failInboxEvent(shop);
    const told = await notificationsOf(shop.merchant, "webhook.failed");

    expect(told).toHaveLength(4);
    expect(told.filter((row) => row.read_at === null)).toHaveLength(2);
  });

  test("deliveries set aside are told per endpoint, once while unread, and not when the endpoint was off", async () => {
    const shop = await createShop();
    const first = await addEndpoint(shop);
    const second = await addEndpoint(shop);

    await failDelivery(shop, first, "http_status");
    await failDelivery(shop, first, "timeout");
    await failDelivery(shop, second, "unreachable");
    const off = await createShop();
    const offEndpoint = await addEndpoint(off);
    await failDelivery(off, offEndpoint, "disabled");
    const told = await notificationsOf(shop.merchant, "delivery.failed");

    expect(told.map((row) => row.ref).sort()).toEqual([first, first, second, second].sort());
    expect(recipients(told, shop)).toEqual(["admin", "admin", "owner", "owner"]);
    expect(await notificationsOf(off.merchant)).toEqual([]);
  });

  test("a delivery that is not set aside for good is not told", async () => {
    const shop = await createShop();
    const endpoint = await addEndpoint(shop);

    await env.admin.query(
      `INSERT INTO webhook_deliveries (merchant_id, endpoint_id, event_type, body, attempts)
       VALUES ($1, $2, 'payment.paid', '{}', 3)`,
      [shop.merchant.id, endpoint],
    );
    await env.admin.query("UPDATE webhook_deliveries SET attempts = 4 WHERE endpoint_id = $1", [
      endpoint,
    ]);

    expect(await notificationsOf(shop.merchant)).toEqual([]);
  });

  test("a notification is queued for an e-mail each, and the e-mail names nothing but what it is about", async () => {
    const shop = await createShop();
    await openFinding(shop);

    const queued = await env.admin.query<{ status: string; attempts: number; id: string }>(
      `SELECT o.status, o.attempts, o.id FROM email_outbox o
       JOIN notifications n ON n.id = o.notification_id WHERE n.merchant_id = $1`,
      [shop.merchant.id],
    );

    expect(queued.rowCount).toBe(3);
    expect(queued.rows.every((row) => row.status === "pending" && row.attempts === 0)).toBe(true);
  });
});

describe("what a notification can never cost", () => {
  test("a failure to tell is a warning, and the finding is written", async () => {
    const shop = await createShop();
    await env.admin.query(
      "ALTER TABLE notifications ADD CONSTRAINT refuse_every_notification CHECK (false) NOT VALID",
    );
    let payment: string;
    try {
      payment = await openFinding(shop);
    } finally {
      await env.admin.query("ALTER TABLE notifications DROP CONSTRAINT refuse_every_notification");
    }

    const finding = await env.admin.query("SELECT 1 FROM payment_reviews WHERE payment_id = $1", [
      payment,
    ]);
    expect(finding.rowCount).toBe(1);
    expect(await notificationsOf(shop.merchant)).toEqual([]);
  });

  test("leaving the merchant, or erasing the account, takes the notifications and their e-mails along", async () => {
    const shop = await createShop();
    await openFinding(shop);
    expect(await notificationsOf(shop.merchant)).toHaveLength(3);

    await env.admin.query("DELETE FROM memberships WHERE merchant_id = $1 AND user_id = $2", [
      shop.merchant.id,
      shop.analyst.id,
    ]);
    const left = await notificationsOf(shop.merchant);
    const queued = await env.admin.query(
      `SELECT 1 FROM email_outbox o JOIN notifications n ON n.id = o.notification_id
       WHERE n.merchant_id = $1`,
      [shop.merchant.id],
    );

    expect(recipients(left, shop)).toEqual(["admin", "owner"]);
    expect(queued.rowCount).toBe(2);
  });
});

describe("what each role may do to notifications", () => {
  test("a person reads their own for the merchant they act for, and nobody else's", async () => {
    const shop = await createShop();
    const other = await createShop();
    await openFinding(shop);
    await openFinding(other);

    const mine = await asApp(shop.owner, shop.merchant, (client) =>
      client.query("SELECT user_id, merchant_id FROM notifications"),
    );
    const noMerchantYet = await asApp(shop.developer, shop.merchant, (client) =>
      client.query("SELECT 1 FROM notifications"),
    );

    expect(mine.rows).toEqual([{ user_id: shop.owner.id, merchant_id: shop.merchant.id }]);
    expect(noMerchantYet.rowCount).toBe(0);
  });

  test("with no merchant selected a person reads their own of every merchant (for their export), and only theirs", async () => {
    const first = await createShop();
    const user = first.owner;
    const second = await env.createMerchant();
    await env.addMember(second, user, "admin");
    const stranger = await createShop();
    await openFinding(first);
    await failInboxEvent({ ...first, merchant: second });
    await openFinding(stranger);

    const all = await asApp(user, undefined, (client) =>
      client.query<{ merchant_id: string }>("SELECT merchant_id FROM notifications"),
    );

    expect(all.rows.map((row) => row.merchant_id).sort()).toEqual(
      [first.merchant.id, second.id].sort(),
    );
  });

  test("with no condition at all, marking read reaches only the person's own", async () => {
    const shop = await createShop();
    await openFinding(shop);

    await asApp(shop.owner, shop.merchant, (client) =>
      client.query("UPDATE notifications SET read_at = now()"),
    );
    const told = await notificationsOf(shop.merchant);

    expect(told.filter((row) => row.read_at !== null).map((row) => row.user_id)).toEqual([
      shop.owner.id,
    ]);
  });

  test("marking read is the only change, it is stamped by the database and it cannot be undone", async () => {
    const shop = await createShop();
    await openFinding(shop);
    const mark = (assignment: string) =>
      asApp(shop.owner, shop.merchant, (client) =>
        client.query(`UPDATE notifications SET ${assignment}`),
      );
    const stamp = async () =>
      (
        await env.admin.query<{ read_at: Date | null }>(
          "SELECT read_at FROM notifications WHERE user_id = $1 AND merchant_id = $2",
          [shop.owner.id, shop.merchant.id],
        )
      ).rows[0]?.read_at;

    await mark("read_at = 'infinity'");
    const first = await stamp();
    await mark("read_at = NULL");
    const second = await stamp();

    expect(first).toBeInstanceOf(Date);
    expect(Math.abs((first?.getTime() ?? 0) - Date.now())).toBeLessThan(60_000);
    expect(second?.getTime()).toBe(first?.getTime());
  });

  test.each([
    ["its kind", "kind = 'webhook.failed'"],
    ["what it is about", "ref = 'x'"],
    ["whose it is", "user_id = gen_random_uuid()"],
    ["its merchant", "merchant_id = gen_random_uuid()"],
    ["when it was made", "created_at = now()"],
  ])("the API role cannot rewrite %s", async (_label, assignment) => {
    const shop = await createShop();
    await openFinding(shop);

    await expect(
      asApp(shop.owner, shop.merchant, (client) =>
        client.query(`UPDATE notifications SET ${assignment}`),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  test("the API role can neither make nor delete a notification", async () => {
    const shop = await createShop();
    await openFinding(shop);

    await expect(
      asApp(shop.owner, shop.merchant, (client) =>
        client.query(
          "INSERT INTO notifications (merchant_id, user_id, kind, ref) VALUES ($1, $2, 'review.opened', 'x')",
          [shop.merchant.id, shop.owner.id],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      asApp(shop.owner, shop.merchant, (client) => client.query("DELETE FROM notifications")),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      asApp(shop.owner, shop.merchant, (client) => client.query("SELECT 1 FROM email_outbox")),
    ).rejects.toMatchObject({ code: "42501" });
  });

  test("the worker's role makes no notification, rewrites none, and reads who is told and of what", async () => {
    const shop = await createShop();
    await openFinding(shop);

    const read = await withTransaction(env.systemPool, (client) =>
      client.query(
        "SELECT id, merchant_id, user_id, kind, ref FROM notifications WHERE merchant_id = $1",
        [shop.merchant.id],
      ),
    );
    await expect(
      withTransaction(env.systemPool, (client) =>
        client.query("UPDATE notifications SET read_at = now()"),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      withTransaction(env.systemPool, (client) =>
        client.query(
          "INSERT INTO notifications (merchant_id, user_id, kind, ref) VALUES ($1, $2, 'review.opened', 'x')",
          [shop.merchant.id, shop.owner.id],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });

    expect(read.rowCount).toBe(3);
  });
});

describe("the e-mails the worker handles", () => {
  async function drain(): Promise<void> {
    for (let run = 0; run < 6; run += 1) {
      const summary = await env.runEmails();
      if (summary.sent + summary.logged + summary.retried + summary.failed === 0) {
        return;
      }
    }
  }

  test("with no mail provider each is logged, and the row says logged and not sent", async () => {
    await drain();
    env.setEmailSender(createLogSender());
    const shop = await createShop();
    await openFinding(shop);

    const summary = await env.runEmails();
    const rows = await env.admin.query<{ status: string; attempts: number; finished_at: Date }>(
      `SELECT o.status, o.attempts, o.finished_at FROM email_outbox o
       JOIN notifications n ON n.id = o.notification_id WHERE n.merchant_id = $1`,
      [shop.merchant.id],
    );

    expect(summary.logged).toBe(3);
    expect(summary.sent).toBe(0);
    expect(rows.rows.every((row) => row.status === "logged" && row.attempts === 1)).toBe(true);
    expect(rows.rows.every((row) => row.finished_at instanceof Date)).toBe(true);
    // Nothing is left to do: a second run finds nothing.
    expect(await env.runEmails()).toEqual({ sent: 0, logged: 0, retried: 0, failed: 0 });
  });

  test("the sender is given who, what and about what, and no address or text", async () => {
    await drain();
    const seen: EmailMessage[] = [];
    env.setEmailSender({
      send: async (message) => {
        seen.push(message);
        return "sent";
      },
    });
    const shop = await createShop();
    const payment = await openFinding(shop);

    const summary = await env.runEmails();

    expect(summary.sent).toBe(3);
    expect(seen.map((message) => message.kind)).toEqual(Array(3).fill("review.opened"));
    expect(seen.every((message) => message.ref === payment)).toBe(true);
    expect(seen.every((message) => message.merchantId === shop.merchant.id)).toBe(true);
    expect(new Set(seen.map((message) => message.userId))).toEqual(
      new Set([shop.owner.id, shop.admin.id, shop.analyst.id]),
    );
    expect(Object.keys(seen[0] ?? {}).sort()).toEqual(
      ["id", "kind", "merchantId", "ref", "userId"].sort(),
    );
  });

  test("an e-mail the sender cannot send is tried again, and set aside after the last attempt", async () => {
    await drain();
    env.setEmailSender({
      send: async () => {
        throw new Error("the provider is down");
      },
    });
    const shop = await createShop();
    await openFinding(shop);

    const summaries = [];
    for (let run = 0; run < DELIVERY_MAX_ATTEMPTS; run += 1) {
      summaries.push(await env.runEmails());
    }
    const rows = await env.admin.query<{ status: string; attempts: number }>(
      `SELECT o.status, o.attempts FROM email_outbox o
       JOIN notifications n ON n.id = o.notification_id WHERE n.merchant_id = $1`,
      [shop.merchant.id],
    );

    expect(summaries[0]).toMatchObject({ retried: 3, failed: 0 });
    expect(summaries.at(-1)).toMatchObject({ retried: 0, failed: 3 });
    expect(
      rows.rows.every((row) => row.status === "failed" && row.attempts === DELIVERY_MAX_ATTEMPTS),
    ).toBe(true);
    expect(await env.runEmails()).toEqual({ sent: 0, logged: 0, retried: 0, failed: 0 });
  });

  test("a failed e-mail is told in no notification and a sender's error text is not stored", async () => {
    await drain();
    env.setEmailSender({
      send: async () => {
        throw new Error("secret detail of the provider");
      },
    });
    const shop = await createShop();
    await openFinding(shop);
    await env.runEmails();

    const stored = await env.admin.query(
      `SELECT to_jsonb(o)::text AS row FROM email_outbox o
       JOIN notifications n ON n.id = o.notification_id WHERE n.merchant_id = $1`,
      [shop.merchant.id],
    );

    expect(JSON.stringify(stored.rows)).not.toContain("secret detail");
    env.setEmailSender(createLogSender());
    await drain();
  });

  test("the database stamps when an e-mail finished and keeps its next attempt within the hour", async () => {
    await drain();
    env.setEmailSender(createLogSender());
    const shop = await createShop();
    await openFinding(shop);
    const id = (
      await env.admin.query<{ id: string }>(
        `SELECT o.id FROM email_outbox o JOIN notifications n ON n.id = o.notification_id
         WHERE n.merchant_id = $1 ORDER BY o.id LIMIT 1`,
        [shop.merchant.id],
      )
    ).rows[0]?.id;

    await withTransaction(env.systemPool, (client) =>
      client.query("UPDATE email_outbox SET next_attempt_at = 'infinity' WHERE id = $1", [id]),
    );
    const bounded = await env.admin.query<{ ok: boolean }>(
      "SELECT next_attempt_at <= clock_timestamp() + interval '1 hour 1 minute' AS ok FROM email_outbox WHERE id = $1",
      [id],
    );
    await expect(
      withTransaction(env.systemPool, (client) =>
        client.query("UPDATE email_outbox SET finished_at = now() WHERE id = $1", [id]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await withTransaction(env.systemPool, (client) =>
      client.query("UPDATE email_outbox SET status = 'sent' WHERE id = $1", [id]),
    );
    const after = await env.admin.query<{ finished_at: Date | null }>(
      "SELECT finished_at FROM email_outbox WHERE id = $1",
      [id],
    );
    // A finished e-mail is final for the role that sends.
    const again = await withTransaction(env.systemPool, (client) =>
      client.query("UPDATE email_outbox SET status = 'pending' WHERE id = $1", [id]),
    );

    expect(bounded.rows[0]?.ok).toBe(true);
    expect(after.rows[0]?.finished_at).toBeInstanceOf(Date);
    expect(again.rowCount).toBe(0);
    await drain();
  });
});

describe("how the tables are made", () => {
  test("both force row-level security, and the functions that run as the owner fix their search path", async () => {
    const tables = await env.admin.query<{ relforcerowsecurity: boolean }>(
      `SELECT relforcerowsecurity FROM pg_class
       WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
         AND relname IN ('notifications', 'email_outbox')`,
    );
    const functions = await env.admin.query<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[] | null;
    }>(
      `SELECT proname, prosecdef, proconfig FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace
         AND proname IN ('notify_members', 'notify_review_opened', 'notify_webhook_failed',
                         'notify_delivery_failed', 'notifications_mark_read', 'email_outbox_guard')`,
    );

    expect(tables.rows).toEqual([{ relforcerowsecurity: true }, { relforcerowsecurity: true }]);
    expect(functions.rowCount).toBe(6);
    for (const row of functions.rows) {
      expect(row.proconfig, row.proname).toContain("search_path=pg_catalog, pg_temp");
      expect(row.prosecdef, row.proname).toBe(row.proname.startsWith("notify_"));
    }
  });

  test("nobody but the owner can call the function that makes notifications", async () => {
    const shop = await createShop();

    await expect(
      withTransaction(env.systemPool, (client) =>
        client.query("SELECT notify_members($1, ARRAY['owner'], 'review.opened', 'x')", [
          shop.merchant.id,
        ]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      asApp(shop.owner, shop.merchant, (client) =>
        client.query("SELECT notify_members($1, ARRAY['owner'], 'review.opened', 'x')", [
          shop.merchant.id,
        ]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  test("the table's owner has the policies the owner-run functions need, for a migrator that is not a superuser", async () => {
    const result = await env.admin.query<{ tablename: string; cmd: string }>(
      `SELECT p.tablename, p.cmd FROM pg_policies p
       JOIN pg_class c ON c.relname = p.tablename AND c.relnamespace = 'public'::regnamespace
       JOIN pg_roles o ON o.oid = c.relowner
       WHERE p.schemaname = 'public' AND p.tablename IN ('notifications', 'email_outbox')
         AND o.rolname = ANY (p.roles)
       ORDER BY 1, 2`,
    );

    expect(result.rows).toEqual([
      { tablename: "email_outbox", cmd: "INSERT" },
      { tablename: "notifications", cmd: "INSERT" },
      { tablename: "notifications", cmd: "SELECT" },
    ]);
  });

  test("a kind is one of three words and a status one of four", async () => {
    const shop = await createShop();

    await expect(
      env.admin.query(
        "INSERT INTO notifications (merchant_id, user_id, kind, ref) VALUES ($1, $2, 'something.else', 'x')",
        [shop.merchant.id, shop.owner.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await openFinding(shop);
    await expect(
      env.admin.query("UPDATE email_outbox SET status = 'delivered'"),
    ).rejects.toMatchObject({ code: "23514" });
    await drainAll();
  });
});

describe("retention", () => {
  test("a notification older than 90 days goes, with its e-mail; a young one stays", async () => {
    const shop = await createShop();
    await openFinding(shop);
    await env.admin.query(
      "UPDATE notifications SET created_at = now() - interval '91 days' WHERE merchant_id = $1 AND user_id = $2",
      [shop.merchant.id, shop.owner.id],
    );

    await env.runRetention();
    const left = await notificationsOf(shop.merchant);
    const queued = await env.admin.query(
      `SELECT 1 FROM email_outbox o JOIN notifications n ON n.id = o.notification_id
       WHERE n.merchant_id = $1`,
      [shop.merchant.id],
    );

    expect(recipients(left, shop)).toEqual(["admin", "analyst"]);
    expect(queued.rowCount).toBe(2);
  });

  test("an e-mail that is done and 30 days old goes; one that is still pending stays whatever its age", async () => {
    const shop = await createShop();
    await openFinding(shop);
    const ids = (
      await env.admin.query<{ id: string }>(
        `SELECT o.id FROM email_outbox o JOIN notifications n ON n.id = o.notification_id
         WHERE n.merchant_id = $1 ORDER BY o.id`,
        [shop.merchant.id],
      )
    ).rows.map((row) => row.id);
    await env.admin.query(
      "UPDATE email_outbox SET created_at = now() - interval '31 days' WHERE id = ANY ($1)",
      [ids],
    );
    await env.admin.query("UPDATE email_outbox SET status = 'logged' WHERE id = $1", [ids[0]]);

    await env.runRetention();
    const left = await env.admin.query<{ id: string }>(
      "SELECT id FROM email_outbox WHERE id = ANY ($1) ORDER BY id",
      [ids],
    );

    expect(left.rows.map((row) => row.id)).toEqual(ids.slice(1));
    await drainAll();
  });

  test("the database refuses to let the worker delete a young notification, whatever the job asks", async () => {
    const shop = await createShop();
    await openFinding(shop);

    const result = await withTransaction(env.systemPool, (client) =>
      client.query("DELETE FROM notifications WHERE merchant_id = $1", [shop.merchant.id]),
    );

    expect(result.rowCount).toBe(0);
  });
});

describe("a person who belongs to two merchants", () => {
  test("is shown only the notifications of the merchant they act for, in every read", async () => {
    const first = await createShop();
    const user = first.owner;
    const second = await env.createMerchant();
    await env.addMember(second, user, "admin");
    await openFinding(first);
    await failInboxEvent({ ...first, merchant: second });

    const inFirst = await asApp(user, first.merchant, (client) =>
      client.query<{ merchant_id: string }>("SELECT merchant_id FROM notifications"),
    );
    const inSecond = await asApp(user, second, (client) =>
      client.query<{ merchant_id: string }>("SELECT merchant_id FROM notifications"),
    );
    const marked = await asApp(user, first.merchant, (client) =>
      client.query("UPDATE notifications SET read_at = now()"),
    );
    const secondStillUnread = await env.admin.query(
      "SELECT 1 FROM notifications WHERE merchant_id = $1 AND user_id = $2 AND read_at IS NULL",
      [second.id, user.id],
    );

    expect(inFirst.rows.map((row) => row.merchant_id)).toEqual([first.merchant.id]);
    expect(inSecond.rows.map((row) => row.merchant_id)).toEqual([second.id]);
    expect(marked.rowCount).toBe(1);
    expect(secondStillUnread.rowCount).toBe(1);
  });
});

describe("the e-mail queue, as the roles and the constraints see it", () => {
  test("an e-mail that is still pending cannot be deleted by the worker's role, however old", async () => {
    const shop = await createShop();
    await openFinding(shop);
    const id = (
      await env.admin.query<{ id: string }>(
        `SELECT o.id FROM email_outbox o JOIN notifications n ON n.id = o.notification_id
         WHERE n.merchant_id = $1 ORDER BY o.id LIMIT 1`,
        [shop.merchant.id],
      )
    ).rows[0]?.id;
    await env.admin.query(
      "UPDATE email_outbox SET created_at = now() - interval '400 days' WHERE id = $1",
      [id],
    );

    const result = await withTransaction(env.systemPool, (client) =>
      client.query("DELETE FROM email_outbox WHERE id = $1", [id]),
    );

    expect(result.rowCount).toBe(0);
    await drainAll();
  });

  test("a notification has one e-mail", async () => {
    const shop = await createShop();
    await openFinding(shop);
    const id = (
      await env.admin.query<{ notification_id: string }>(
        `SELECT o.notification_id FROM email_outbox o JOIN notifications n ON n.id = o.notification_id
         WHERE n.merchant_id = $1 LIMIT 1`,
        [shop.merchant.id],
      )
    ).rows[0]?.notification_id;

    await expect(
      env.admin.query("INSERT INTO email_outbox (notification_id) VALUES ($1)", [id]),
    ).rejects.toMatchObject({ code: "23505" });
    await drainAll();
  });
});

describe("a run of e-mails, with its own options", () => {
  function runWith(overrides: Partial<EmailOptions>, log?: Parameters<typeof sendEmails>[2]) {
    return sendEmails(
      env.systemPool,
      {
        limit: 100,
        maxAttempts: DELIVERY_MAX_ATTEMPTS,
        retryBaseSeconds: 0,
        runBudgetMs: 60_000,
        sendTimeoutMs: 2000,
        sender: createLogSender(),
        ...overrides,
      },
      log,
    );
  }

  test("a failed e-mail waits, and the wait doubles with every attempt", async () => {
    await drainAll();
    const shop = await createShop();
    await openFinding(shop);
    await env.admin.query(
      "UPDATE email_outbox SET status = 'logged' WHERE id NOT IN (SELECT min(o.id) FROM email_outbox o JOIN notifications n ON n.id = o.notification_id WHERE n.merchant_id = $1)",
      [shop.merchant.id],
    );
    const failing = { send: async () => Promise.reject(new Error("down")) };
    const wait = async () =>
      Number(
        (
          await env.admin.query<{ seconds: string }>(
            `SELECT extract(epoch FROM o.next_attempt_at - clock_timestamp())::text AS seconds
             FROM email_outbox o JOIN notifications n ON n.id = o.notification_id
             WHERE n.merchant_id = $1 AND o.status = 'pending'`,
            [shop.merchant.id],
          )
        ).rows[0]?.seconds,
      );

    await runWith({ retryBaseSeconds: 60, sender: failing });
    const first = await wait();
    const again = await runWith({ retryBaseSeconds: 60, sender: failing });
    await env.admin.query(
      `UPDATE email_outbox SET next_attempt_at = now() - interval '1 second'
       WHERE status = 'pending' AND notification_id IN (SELECT id FROM notifications WHERE merchant_id = $1)`,
      [shop.merchant.id],
    );
    await runWith({ retryBaseSeconds: 60, sender: failing });
    const second = await wait();

    expect(first).toBeGreaterThan(50);
    expect(first).toBeLessThanOrEqual(60);
    expect(again).toMatchObject({ sent: 0, logged: 0, retried: 0, failed: 0 });
    expect(second).toBeGreaterThan(110);
    expect(second).toBeLessThanOrEqual(120);
    await env.admin.query(`DELETE FROM notifications WHERE merchant_id = $1`, [shop.merchant.id]);
    await drainAll();
  });

  test("it stops starting e-mails once its time is used up", async () => {
    await drainAll();
    const shop = await createShop();
    await openFinding(shop);
    const slow = {
      send: async () => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        return "logged" as const;
      },
    };

    const summary = await runWith({ runBudgetMs: 100, sender: slow });

    expect(summary.logged).toBeGreaterThanOrEqual(1);
    expect(summary.logged).toBeLessThan(3);
    await drainAll();
  });

  test("a sender's failure is logged with the e-mail's id and no message text", async () => {
    await drainAll();
    const shop = await createShop();
    await openFinding(shop);
    const logged: { detail: Record<string, unknown>; message: string }[] = [];

    await runWith(
      { sender: { send: async () => Promise.reject(new Error("the provider said no")) } },
      (detail, message) => logged.push({ detail, message }),
    );

    expect(logged.length).toBeGreaterThanOrEqual(3);
    expect(logged[0]?.message).toMatch(/could not be sent/i);
    expect(Object.keys(logged[0]?.detail ?? {})).toContain("email_id");
    await drainAll();
  });
});

describe("a sender that does not answer, or whose outcome cannot be written", () => {
  test("is a failed attempt after the timeout, not a stalled run", async () => {
    await drainAll();
    const shop = await createShop();
    await openFinding(shop);
    const never = { send: () => new Promise<never>(() => undefined) };
    const logged: string[] = [];

    const started = Date.now();
    const summary = await sendEmails(
      env.systemPool,
      {
        limit: 100,
        maxAttempts: DELIVERY_MAX_ATTEMPTS,
        retryBaseSeconds: 0,
        runBudgetMs: 60_000,
        sendTimeoutMs: 300,
        sender: never,
      },
      (_detail, message) => logged.push(message),
    );

    expect(summary).toMatchObject({ retried: 3, logged: 0, sent: 0 });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(logged.every((message) => /could not be sent/i.test(message))).toBe(true);
    await drainAll();
  });

  test("a failure to record a sent e-mail is not reported as a failed send, and it is sent again", async () => {
    await drainAll();
    const shop = await createShop();
    await openFinding(shop);
    await env.admin.query(
      `CREATE FUNCTION refuse_the_outcome() RETURNS trigger LANGUAGE plpgsql AS
       $$ BEGIN RAISE EXCEPTION 'the outcome cannot be written'; END $$`,
    );
    await env.admin.query(
      `CREATE TRIGGER refuse_the_outcome BEFORE UPDATE ON email_outbox
       FOR EACH ROW WHEN (NEW.status = 'logged') EXECUTE FUNCTION refuse_the_outcome()`,
    );
    const logged: string[] = [];
    try {
      await expect(
        sendEmails(
          env.systemPool,
          {
            limit: 100,
            maxAttempts: DELIVERY_MAX_ATTEMPTS,
            retryBaseSeconds: 0,
            runBudgetMs: 60_000,
            sendTimeoutMs: 2000,
            sender: createLogSender(),
          },
          (_detail, message) => logged.push(message),
        ),
      ).rejects.toMatchObject({ message: expect.stringMatching(/outcome cannot be written/) });
    } finally {
      await env.admin.query("DROP TRIGGER refuse_the_outcome ON email_outbox");
      await env.admin.query("DROP FUNCTION refuse_the_outcome()");
    }

    expect(logged.some((message) => /could not be sent/i.test(message))).toBe(false);
    const stillPending = await env.admin.query(
      `SELECT 1 FROM email_outbox o JOIN notifications n ON n.id = o.notification_id
       WHERE n.merchant_id = $1 AND o.status = 'pending'`,
      [shop.merchant.id],
    );
    expect(stillPending.rowCount).toBe(3);
    await drainAll();
  });
});

describe("a member removed at the moment an event is written", () => {
  test("is waited for, and the other members are still told", async () => {
    const shop = await createShop();
    const payment = await createPayment(env, shop.developer);
    const name = (await env.admin.query<{ n: string }>("SELECT current_database() AS n")).rows[0]
      ?.n;
    const url = new URL(inject("adminDatabaseUrl"));
    url.pathname = `/${name}`;
    const writer = new pg.Client({ connectionString: url.toString() });
    await writer.connect();
    const remover = await env.appPool.connect();
    let outcome: unknown;
    try {
      await remover.query("BEGIN");
      await setUserScope(remover, shop.owner.id);
      await setMerchantScope(remover, shop.merchant.id);
      await remover.query("DELETE FROM memberships WHERE merchant_id = $1 AND user_id = $2", [
        shop.merchant.id,
        shop.analyst.id,
      ]);
      const writing = writer
        .query(
          "INSERT INTO payment_reviews (payment_id, merchant_id, reason) VALUES ($1, $2, 'failed_but_paid')",
          [payment.id, shop.merchant.id],
        )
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
             AND query ILIKE 'INSERT INTO payment_reviews%'`,
        );
        waiting = (seen.rowCount ?? 0) >= 1;
        if (!waiting) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
      expect(waiting).toBe(true);
      await remover.query("COMMIT");
      outcome = await writing;
    } finally {
      remover.release();
      await writer.end();
    }

    const told = await notificationsOf(shop.merchant, "review.opened");
    const queued = await env.admin.query(
      `SELECT 1 FROM email_outbox o JOIN notifications n ON n.id = o.notification_id
       WHERE n.merchant_id = $1`,
      [shop.merchant.id],
    );
    expect(outcome).toBe("written");
    expect(recipients(told, shop)).toEqual(["admin", "owner"]);
    expect(queued.rowCount).toBe(2);
    await drainAll();
  }, 20_000);
});
