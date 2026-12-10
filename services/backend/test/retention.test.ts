import type pg from "pg";
import { describe, expect, test, vi } from "vitest";
import { applyRetention, MAX_BATCHES_PER_RUN } from "../src/worker/retention.ts";

const LIMIT = 5;

interface Script {
  /** What a DELETE answers, by its SQL; throw to make it fail. */
  readonly onDelete: (sql: string) => number;
  /** Whether the advisory lock is free. */
  readonly lockFree?: boolean;
}

/** A pool with no database behind it, to see what the job asks and how it copes. */
function fakePool({ onDelete, lockFree = true }: Script) {
  const deletes: string[] = [];
  const client = {
    query: vi.fn(async (sql: string) => {
      if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("pg_try_advisory_xact_lock")) {
        return { rows: [{ locked: lockFree }], rowCount: 1 };
      }
      deletes.push(sql);
      return { rows: [], rowCount: onDelete(sql) };
    }),
    release: vi.fn(),
  };
  return { pool: { connect: async () => client } as unknown as pg.Pool, deletes };
}

const tableOf = (sql: string): string => /DELETE FROM (\w+)/.exec(sql)?.[1] ?? "?";

describe("applyRetention", () => {
  test("stops at the first batch that is not full, one DELETE a table", async () => {
    const { pool, deletes } = fakePool({ onDelete: () => LIMIT - 1 });

    const summary = await applyRetention(pool, { limit: LIMIT });

    expect(deletes).toHaveLength(9);
    expect(summary).toEqual({
      idempotency_keys: LIMIT - 1,
      webhook_inbox: LIMIT - 1,
      outbox_events: LIMIT - 1,
      webhook_deliveries: LIMIT - 1,
      notifications: LIMIT - 1,
      email_outbox: LIMIT - 1,
      audit_log: LIMIT - 1,
      unlinked_proofs: LIMIT - 1,
      erased_accounts: LIMIT - 1,
      failed: [],
    });
  });

  test("works through full batches, but only so many in one run", async () => {
    const { pool, deletes } = fakePool({ onDelete: () => LIMIT });

    const summary = await applyRetention(pool, { limit: LIMIT });

    const perTable = deletes.filter((sql) => tableOf(sql) === "idempotency_keys");
    expect(perTable).toHaveLength(MAX_BATCHES_PER_RUN);
    expect(summary.idempotency_keys).toBe(MAX_BATCHES_PER_RUN * LIMIT);
  });

  test("a table that fails does not keep the others from running, and is reported", async () => {
    const log = vi.fn();
    const { pool } = fakePool({
      onDelete: (sql) => {
        if (tableOf(sql) === "idempotency_keys") {
          throw Object.assign(new Error("canceling statement due to statement timeout"), {
            code: "57014",
          });
        }
        return 3;
      },
    });

    const summary = await applyRetention(pool, { limit: LIMIT }, log);

    expect(summary).toEqual({
      idempotency_keys: 0,
      webhook_inbox: 3,
      outbox_events: 3,
      webhook_deliveries: 3,
      notifications: 3,
      email_outbox: 3,
      audit_log: 3,
      unlinked_proofs: 3,
      erased_accounts: 3,
      failed: ["idempotency_keys"],
    });
    expect(log).toHaveBeenCalledWith(
      { table: "idempotency_keys", code: "57014" },
      "retention failed",
    );
  });

  test("logs the table and the error code, never the error's own text", async () => {
    const log = vi.fn();
    const { pool } = fakePool({
      onDelete: () => {
        throw Object.assign(new Error("duplicate key value (merchant 42, key 'secret')"), {
          code: "23505",
        });
      },
    });

    await applyRetention(pool, { limit: LIMIT }, log);

    expect(JSON.stringify(log.mock.calls)).not.toMatch(/merchant 42|secret/);
  });

  test("backs off a table whose lock another run holds, and does not call that a failure", async () => {
    const { pool, deletes } = fakePool({ onDelete: () => LIMIT, lockFree: false });

    const summary = await applyRetention(pool, { limit: LIMIT });

    expect(deletes).toEqual([]);
    expect(summary).toEqual({
      idempotency_keys: 0,
      webhook_inbox: 0,
      outbox_events: 0,
      webhook_deliveries: 0,
      notifications: 0,
      email_outbox: 0,
      audit_log: 0,
      unlinked_proofs: 0,
      erased_accounts: 0,
      failed: [],
    });
  });
});
