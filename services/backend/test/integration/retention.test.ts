import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MAX_BATCHES_PER_RUN, RETENTION } from "../../src/worker/retention.ts";
import { bearer } from "../helpers/tokens.ts";
import {
  createEventsEnvironment,
  type EventsEnvironment,
  RETENTION_TEST_LIMIT,
  TASK_TOKEN,
} from "./fixtures.ts";
import { createPaidPayment } from "./flows.ts";

// Retention (ADR 0016). The periods are written into the database's own
// row-level security, so the worker cannot delete a row younger than its period
// whatever it is asked to do; these tests check both the job and that guard.

let env: EventsEnvironment;
let merchantId: string;

beforeAll(async () => {
  env = await createEventsEnvironment();
  merchantId = (await env.createMerchant()).id;
});
afterAll(async () => {
  await env.close();
});

const PERMISSION_DENIED = "42501";
const CHECK_VIOLATION = "23514";

const ago = (interval: string) => `now() - interval '${interval}'`;

async function addKey(age: string): Promise<string> {
  const key = randomUUID();
  await env.admin.query(
    `INSERT INTO idempotency_keys (merchant_id, key, request_hash, status, created_at)
     VALUES ($1, $2, 'hash', 'completed', ${ago(age)})`,
    [merchantId, key],
  );
  return key;
}

/** Inserted as the superuser, which is the only way to give a row an old timestamp. */
async function addInbox(
  status: "received" | "processed" | "ignored" | "failed",
  age: string,
  options: { processedAt?: "same" | "null" } = {},
): Promise<string> {
  const eventId = `evt_${randomUUID().replaceAll("-", "")}`;
  const finished = status === "processed" || status === "ignored";
  const processedAt = finished && options.processedAt !== "null" ? ago(age) : "NULL";
  await env.admin.query(
    `INSERT INTO webhook_inbox (provider_event_id, event_type, payload, provider_created_at,
                                status, received_at, last_received_at, processed_at)
     VALUES ($1, 'checkout.session.completed', '{}', ${ago(age)}, $2,
             ${ago(age)}, ${ago(age)}, ${processedAt})`,
    [eventId, status],
  );
  return eventId;
}

async function addOutbox(publishedAge: string | null): Promise<string> {
  const aggregate = randomUUID();
  await env.admin.query(
    `INSERT INTO outbox_events (merchant_id, event_type, aggregate_type, aggregate_id, payload,
                                created_at, published_at)
     VALUES ($1, 'payment.paid', 'payment', $2, '{}', ${ago(publishedAge ?? "400 days")},
             ${publishedAge === null ? "NULL" : ago(publishedAge)})`,
    [merchantId, aggregate],
  );
  return aggregate;
}

async function addAuditAt(timestampSql: string): Promise<string> {
  const action = `test.${randomUUID()}`;
  await env.admin.query(
    `INSERT INTO audit_log (merchant_id, actor_user_id, action, occurred_at)
     VALUES ($1, $2, $3, ${timestampSql})`,
    [merchantId, randomUUID(), action],
  );
  return action;
}

const addAudit = (age: string) => addAuditAt(ago(age));

async function present(sql: string, value: string): Promise<boolean> {
  return (await env.admin.query(sql, [value])).rowCount === 1;
}

const keyExists = (key: string) => present("SELECT 1 FROM idempotency_keys WHERE key = $1", key);
const inboxExists = (id: string) =>
  present("SELECT 1 FROM webhook_inbox WHERE provider_event_id = $1", id);
const outboxExists = (aggregate: string) =>
  present("SELECT 1 FROM outbox_events WHERE aggregate_id = $1", aggregate);
const auditExists = (action: string) =>
  present("SELECT 1 FROM audit_log WHERE action = $1", action);

/** An unlinked proof (ADR 0017), erased `erasedAge` ago. Its subject names it in the assertions. */
async function addProofAt(erasedAtSql: string): Promise<string> {
  const subject = `test-${randomUUID()}`;
  await env.admin.query(
    `INSERT INTO unlinked_proofs (kind, subject, version, recorded_at, erased_at)
     VALUES ('terms_acceptance', $1, 'v1', now() - interval '10 years', ${erasedAtSql})`,
    [subject],
  );
  return subject;
}

const addProof = (erasedAge: string) => addProofAt(ago(erasedAge));

/** The marker of an erased account, written `age` ago. */
async function addMarker(age: string): Promise<string> {
  const userId = randomUUID();
  await env.admin.query(
    `INSERT INTO erased_accounts (user_id, erased_at) VALUES ($1, ${ago(age)})`,
    [userId],
  );
  return userId;
}

const proofExists = (subject: string) =>
  present("SELECT 1 FROM unlinked_proofs WHERE subject = $1", subject);
const markerExists = (userId: string) =>
  present("SELECT 1 FROM erased_accounts WHERE user_id = $1", userId);

/** Runs the job until it has nothing left to delete, so a test starts from a clean slate. */
async function drain(): Promise<void> {
  for (let run = 0; run < 50; run += 1) {
    const summary = await env.runRetention();
    const deleted =
      summary.idempotency_keys +
      summary.webhook_inbox +
      summary.outbox_events +
      summary.audit_log +
      summary.unlinked_proofs +
      summary.erased_accounts;
    if (deleted === 0) {
      return;
    }
  }
  throw new Error("retention never ran out of rows to delete");
}

describe("the retention job", () => {
  test("deletes idempotency keys older than 30 days and keeps the rest", async () => {
    const [recent, almost, over, ancient] = await Promise.all([
      addKey("1 day"),
      addKey("29 days"),
      addKey("31 days"),
      addKey("400 days"),
    ]);

    await env.runRetention();

    expect(await keyExists(recent as string)).toBe(true);
    expect(await keyExists(almost as string)).toBe(true);
    expect(await keyExists(over as string)).toBe(false);
    expect(await keyExists(ancient as string)).toBe(false);
  });

  test("keeps a webhook that was processed or set aside for 90 and 180 days, and never an unfinished one", async () => {
    const rows = {
      processedKept: await addInbox("processed", "89 days"),
      processedGone: await addInbox("processed", "91 days"),
      ignoredGone: await addInbox("ignored", "91 days"),
      failedKept: await addInbox("failed", "179 days"),
      failedAt91Kept: await addInbox("failed", "91 days"),
      failedGone: await addInbox("failed", "181 days"),
      receivedForever: await addInbox("received", "400 days"),
    };

    await env.runRetention();

    expect(await inboxExists(rows.processedKept)).toBe(true);
    expect(await inboxExists(rows.processedGone)).toBe(false);
    expect(await inboxExists(rows.ignoredGone)).toBe(false);
    expect(await inboxExists(rows.failedKept)).toBe(true);
    expect(await inboxExists(rows.failedAt91Kept)).toBe(true);
    expect(await inboxExists(rows.failedGone)).toBe(false);
    expect(await inboxExists(rows.receivedForever)).toBe(true);
  });

  test("counts a processed webhook with no processing time from when it was received", async () => {
    const kept = await addInbox("processed", "89 days", { processedAt: "null" });
    const gone = await addInbox("processed", "91 days", { processedAt: "null" });

    await env.runRetention();

    expect(await inboxExists(kept)).toBe(true);
    expect(await inboxExists(gone)).toBe(false);
  });

  test("deletes published outbox events older than 30 days, and never one that is unpublished", async () => {
    const kept = await addOutbox("29 days");
    const gone = await addOutbox("31 days");
    const unpublished = await addOutbox(null);

    await env.runRetention();

    expect(await outboxExists(kept)).toBe(true);
    expect(await outboxExists(gone)).toBe(false);
    expect(await outboxExists(unpublished)).toBe(true);
  });

  test("deletes audit entries older than five years and keeps the rest, a day either side of the line", async () => {
    const [fourYears, justUnder, justOver, sixYears] = await Promise.all([
      addAudit("4 years"),
      addAuditAt("now() - interval '5 years' + interval '1 day'"),
      addAuditAt("now() - interval '5 years' - interval '1 day'"),
      addAudit("6 years"),
    ]);

    await env.runRetention();

    expect(await auditExists(fourYears as string)).toBe(true);
    expect(await auditExists(justUnder as string)).toBe(true);
    expect(await auditExists(justOver as string)).toBe(false);
    expect(await auditExists(sixYears as string)).toBe(false);
  });

  test("deletes unlinked proofs three years after the erasure, a day either side of the line", async () => {
    const [recent, justUnder, justOver, ancient] = await Promise.all([
      addProof("1 day"),
      addProofAt("now() - interval '3 years' + interval '1 day'"),
      addProofAt("now() - interval '3 years' - interval '1 day'"),
      addProof("9 years"),
    ]);

    await env.runRetention();

    expect(await proofExists(recent)).toBe(true);
    expect(await proofExists(justUnder)).toBe(true);
    expect(await proofExists(justOver)).toBe(false);
    expect(await proofExists(ancient)).toBe(false);
  });

  test("counts the three years from the erasure, not from when the person accepted the text", async () => {
    const subject = `test-${randomUUID()}`;
    await env.admin.query(
      `INSERT INTO unlinked_proofs (kind, subject, version, recorded_at, erased_at)
       VALUES ('terms_acceptance', $1, 'v1', now() - interval '20 years', now() - interval '1 day')`,
      [subject],
    );

    await env.runRetention();

    expect(await proofExists(subject)).toBe(true);
  });

  test("deletes the marker of an erased account after eight days by its date, at least seven after the erasure", async () => {
    // A marker dated a day before it was written (late in the day) is the worst case.
    const [fresh, almost, over] = await Promise.all([
      addMarker("1 hour"),
      addMarker("7 days 23 hours"),
      addMarker("9 days"),
    ]);

    await env.runRetention();

    expect(await markerExists(fresh)).toBe(true);
    expect(await markerExists(almost)).toBe(true);
    expect(await markerExists(over)).toBe(false);
  });

  test("says how many it deleted from each, and that none failed", async () => {
    await drain();
    await addKey("100 days");
    await addKey("100 days");
    await addInbox("processed", "100 days");
    await addOutbox("100 days");
    await addAudit("7 years");
    await addProof("4 years");
    await addMarker("10 days");

    const summary = await env.runRetention();

    expect(summary).toEqual({
      idempotency_keys: 2,
      webhook_inbox: 1,
      outbox_events: 1,
      webhook_deliveries: 0,
      notifications: 0,
      email_outbox: 0,
      audit_log: 1,
      unlinked_proofs: 1,
      erased_accounts: 1,
      failed: [],
    });
  });

  test("works through a backlog a bounded amount at a time", async () => {
    await drain();
    const backlog = MAX_BATCHES_PER_RUN * RETENTION_TEST_LIMIT + 200;
    await env.admin.query(
      `INSERT INTO idempotency_keys (merchant_id, key, request_hash, status, created_at)
       SELECT $1, 'bulk-' || n, 'hash', 'completed', now() - interval '100 days'
       FROM generate_series(1, ${backlog}) AS n`,
      [merchantId],
    );

    const first = await env.runRetention();
    const second = await env.runRetention();
    const third = await env.runRetention();

    expect(first.idempotency_keys).toBe(MAX_BATCHES_PER_RUN * RETENTION_TEST_LIMIT);
    expect(second.idempotency_keys).toBe(200);
    expect(third.idempotency_keys).toBe(0);
  });

  test("backs off a table another run is working on, then deletes once it is free", async () => {
    await drain();
    const old = await addKey("100 days");
    await env.admin.query("BEGIN");
    await env.admin.query("SELECT pg_advisory_xact_lock(hashtext('retention:idempotency_keys'))");

    let whileHeld: Awaited<ReturnType<typeof env.runRetention>>;
    try {
      whileHeld = await env.runRetention();
    } finally {
      await env.admin.query("ROLLBACK");
    }
    const afterRelease = await env.runRetention();

    expect(whileHeld.idempotency_keys).toBe(0);
    expect(whileHeld.failed).toEqual([]);
    expect(afterRelease.idempotency_keys).toBe(1);
    expect(await keyExists(old)).toBe(false);
  });

  test("never touches payments, their events, refunds or the ledger", async () => {
    const owner = await env.createUser();
    const shop = await env.createMerchant();
    await env.addMember(shop, owner, "owner");
    await createPaidPayment(env, owner);
    const count = async (table: string) =>
      Number((await env.admin.query(`SELECT count(*) FROM ${table}`)).rows[0].count);
    const tables = [
      "payments",
      "payment_events",
      "ledger_entries",
      "ledger_transactions",
      "refunds",
    ];
    const before = await Promise.all(tables.map(count));

    await env.runRetention();

    expect(await Promise.all(tables.map(count))).toEqual(before);
    expect(before[0]).toBeGreaterThan(0);
  });

  test("is refused without the task token", async () => {
    const withoutToken = await env.worker.inject({ method: "POST", url: "/tasks/retention" });
    const wrongToken = await env.worker.inject({
      method: "POST",
      url: "/tasks/retention",
      headers: bearer(`${TASK_TOKEN}-wrong`),
    });

    expect(withoutToken.statusCode).toBe(401);
    expect(wrongToken.statusCode).toBe(401);
  });
});

describe("the periods in the job and in the database's policies", () => {
  test("agree, so the job neither stalls on rows the database refuses nor waits longer than it has to", async () => {
    const result = await env.admin.query<{ policyname: string; qual: string }>(
      "SELECT policyname, qual FROM pg_policies WHERE policyname LIKE '%_system_delete'",
    );
    const policy = (name: string) => result.rows.find((row) => row.policyname === name)?.qual ?? "";

    expect(policy("idempotency_keys_system_delete")).toContain(
      `'${RETENTION.idempotencyKeyDays} days'::interval`,
    );
    expect(policy("webhook_inbox_system_delete")).toContain(
      `'${RETENTION.webhookProcessedDays} days'::interval`,
    );
    expect(policy("webhook_inbox_system_delete")).toContain(
      `'${RETENTION.webhookFailedDays} days'::interval`,
    );
    expect(policy("outbox_events_system_delete")).toContain(
      `'${RETENTION.outboxPublishedDays} days'::interval`,
    );
    expect(policy("webhook_deliveries_system_delete")).toContain(
      `'${RETENTION.webhookDeliveryDays} days'::interval`,
    );
    expect(policy("notifications_system_delete")).toContain(
      `'${RETENTION.notificationDays} days'::interval`,
    );
    expect(policy("email_outbox_system_delete")).toContain(
      `'${RETENTION.emailOutboxDays} days'::interval`,
    );
    expect(policy("audit_log_system_delete")).toContain(
      `'${RETENTION.auditYears} years'::interval`,
    );
    expect(policy("unlinked_proofs_system_delete")).toContain(
      `'${RETENTION.unlinkedProofYears} years'::interval`,
    );
    expect(policy("erased_accounts_system_delete")).toContain(
      `'${RETENTION.erasedAccountDays} days'::interval`,
    );
  });
});

describe("the database's own guard, whatever the job asks", () => {
  async function run(pool: pg.Pool, sql: string): Promise<number | string> {
    try {
      const result = await pool.query(sql);
      return result.rowCount ?? 0;
    } catch (error) {
      return (error as { code?: string }).code ?? "error";
    }
  }

  test("the worker's role cannot delete a young idempotency key, even with no WHERE clause", async () => {
    const young = await addKey("1 day");
    const old = await addKey("60 days");

    const deleted = await run(env.systemPool, "DELETE FROM idempotency_keys");

    expect(deleted).toBeGreaterThanOrEqual(1);
    expect(await keyExists(young)).toBe(true);
    expect(await keyExists(old)).toBe(false);
  });

  test("the worker's role cannot delete a webhook that is unfinished or too recent", async () => {
    const unfinished = await addInbox("received", "400 days");
    const recent = await addInbox("processed", "5 days");
    const old = await addInbox("processed", "120 days");

    await run(env.systemPool, "DELETE FROM webhook_inbox");

    expect(await inboxExists(unfinished)).toBe(true);
    expect(await inboxExists(recent)).toBe(true);
    expect(await inboxExists(old)).toBe(false);
  });

  test("the worker's role cannot delete an unpublished or recent outbox event", async () => {
    const unpublished = await addOutbox(null);
    const recent = await addOutbox("2 days");
    const old = await addOutbox("60 days");

    await run(env.systemPool, "DELETE FROM outbox_events");

    expect(await outboxExists(unpublished)).toBe(true);
    expect(await outboxExists(recent)).toBe(true);
    expect(await outboxExists(old)).toBe(false);
  });

  test("the worker's role cannot delete a recent audit entry", async () => {
    const recent = await addAudit("1 year");
    const old = await addAudit("8 years");

    await run(env.systemPool, "DELETE FROM audit_log");

    expect(await auditExists(recent)).toBe(true);
    expect(await auditExists(old)).toBe(false);
  });

  test("the worker's role cannot delete a recent unlinked proof or a recent marker", async () => {
    const [youngProof, oldProof] = [await addProof("1 year"), await addProof("4 years")];
    const [youngMarker, oldMarker] = [await addMarker("1 day"), await addMarker("30 days")];

    await run(env.systemPool, "DELETE FROM unlinked_proofs");
    await run(env.systemPool, "DELETE FROM erased_accounts");

    expect(await proofExists(youngProof)).toBe(true);
    expect(await proofExists(oldProof)).toBe(false);
    expect(await markerExists(youngMarker)).toBe(true);
    expect(await markerExists(oldMarker)).toBe(false);
  });

  describe("what the worker can see and write of the tables of erased accounts", () => {
    test("a young proof or marker is invisible to it", async () => {
      await addProof("1 year");
      const marker = await addMarker("1 day");

      const proofs = await env.systemPool.query(
        "SELECT id FROM unlinked_proofs WHERE erased_at > now() - interval '2 years'",
      );
      const markers = await env.systemPool.query(
        "SELECT user_id FROM erased_accounts WHERE user_id = $1",
        [marker],
      );

      expect(proofs.rowCount).toBe(0);
      expect(markers.rowCount).toBe(0);
    });

    test.each([
      ["what the proof was for", "SELECT subject FROM unlinked_proofs"],
      ["which version of it", "SELECT version FROM unlinked_proofs"],
      ["when it was accepted", "SELECT recorded_at FROM unlinked_proofs"],
    ])("%s is not readable by it at all", async (_what, sql) => {
      expect(await run(env.systemPool, sql)).toBe(PERMISSION_DENIED);
    });

    test.each([
      "UPDATE unlinked_proofs SET erased_at = now()",
      "INSERT INTO unlinked_proofs (kind, subject, version, recorded_at) VALUES ('consent', 'x', 'y', now())",
      "UPDATE erased_accounts SET erased_at = now() - interval '1 year'",
      "INSERT INTO erased_accounts (user_id) VALUES (gen_random_uuid())",
    ])("it cannot rewrite them, so it cannot age a row to delete it: %s", async (sql) => {
      expect(await run(env.systemPool, sql)).toBe(PERMISSION_DENIED);
    });
  });

  describe("it cannot make a row look old and then delete it", () => {
    test("a webhook marked processed 'a year ago' is stamped now, so a DELETE still leaves it", async () => {
      const unfinished = await addInbox("received", "1 day");

      await env.systemPool.query(
        `UPDATE webhook_inbox SET status = 'processed', processed_at = now() - interval '1 year'
         WHERE provider_event_id = $1`,
        [unfinished],
      );
      await run(env.systemPool, "DELETE FROM webhook_inbox");

      expect(await inboxExists(unfinished)).toBe(true);
      const stamped = await env.admin.query<{ age: number }>(
        "SELECT extract(epoch FROM now() - processed_at)::int AS age FROM webhook_inbox WHERE provider_event_id = $1",
        [unfinished],
      );
      expect(stamped.rows[0]?.age).toBeLessThan(60);
    });

    test("a webhook that was already processed cannot be given an older processing time", async () => {
      const recent = await addInbox("processed", "5 days");

      const outcome = await run(
        env.systemPool,
        `UPDATE webhook_inbox SET processed_at = now() - interval '1 year'
         WHERE provider_event_id = '${recent}'`,
      );

      expect(outcome).toBe(CHECK_VIOLATION);
      expect(await inboxExists(recent)).toBe(true);
    });

    test("an event marked published 'a year ago' is stamped now, so a DELETE still leaves it", async () => {
      const unpublished = await addOutbox(null);

      await env.systemPool.query(
        "UPDATE outbox_events SET published_at = now() - interval '1 year' WHERE aggregate_id = $1",
        [unpublished],
      );
      await run(env.systemPool, "DELETE FROM outbox_events");

      expect(await outboxExists(unpublished)).toBe(true);
    });

    test.each([
      ["moved into the past", "now() - interval '1 year'"],
      ["cleared", "NULL"],
    ])("a published event cannot have its publication time %s", async (_name, value) => {
      const recent = await addOutbox("2 days");

      const outcome = await run(
        env.systemPool,
        `UPDATE outbox_events SET published_at = ${value} WHERE aggregate_id = '${recent}'`,
      );

      expect(outcome).toBe(CHECK_VIOLATION);
      expect(await outboxExists(recent)).toBe(true);
    });

    test("the worker's own, honest updates still work: a webhook it marks processed is stamped once", async () => {
      const received = await addInbox("received", "1 day");

      const marked = await run(
        env.systemPool,
        `UPDATE webhook_inbox SET status = 'processed', processed_at = now()
         WHERE provider_event_id = '${received}'`,
      );

      expect(marked).toBe(1);
    });
  });

  describe("what the worker can see of the tables it may delete from", () => {
    test("a young idempotency key or audit entry is invisible to it", async () => {
      const key = await addKey("1 day");
      await addAudit("1 year");

      const keys = await env.systemPool.query("SELECT key FROM idempotency_keys WHERE key = $1", [
        key,
      ]);
      // It may read an entry's id and date only, so the young one is found by its date.
      const entries = await env.systemPool.query(
        "SELECT id FROM audit_log WHERE occurred_at > now() - interval '2 years'",
      );

      expect(keys.rowCount).toBe(0);
      expect(entries.rowCount).toBe(0);
    });

    test.each([
      ["the request hash", "SELECT request_hash FROM idempotency_keys"],
      ["the stored response", "SELECT response_body FROM idempotency_keys"],
      ["what an audit entry says", "SELECT detail FROM audit_log"],
      ["who made an audit entry", "SELECT actor_user_id FROM audit_log"],
    ])("%s is not readable by it at all", async (_what, sql) => {
      expect(await run(env.systemPool, sql)).toBe(PERMISSION_DENIED);
    });

    test.each([
      "UPDATE idempotency_keys SET created_at = now()",
      "UPDATE audit_log SET occurred_at = now()",
      "INSERT INTO audit_log (merchant_id, actor_user_id, action) VALUES (gen_random_uuid(), gen_random_uuid(), 'x')",
    ])("it cannot rewrite the tables whose age protects them: %s", async (sql) => {
      expect(await run(env.systemPool, sql)).toBe(PERMISSION_DENIED);
    });
  });

  test.each([
    "payments",
    "payment_events",
    "refunds",
    "ledger_accounts",
    "ledger_transactions",
    "ledger_entries",
    "memberships",
    "merchants",
    "terms_acceptances",
    "consents",
  ])("the worker's role cannot delete from %s at all", async (table) => {
    expect(await run(env.systemPool, `DELETE FROM ${table}`)).toBe(PERMISSION_DENIED);
  });

  test.each([
    "idempotency_keys",
    "webhook_inbox",
    "outbox_events",
    "audit_log",
    "payments",
    "refunds",
    "ledger_entries",
  ])("the API's role cannot delete from %s", async (table) => {
    expect(await run(env.appPool, `DELETE FROM ${table}`)).toBe(PERMISSION_DENIED);
  });

  test("the webhook receiver's role cannot delete from the inbox", async () => {
    expect(await run(env.webhookPool, "DELETE FROM webhook_inbox")).toBe(PERMISSION_DENIED);
  });
});
