import { describe, expect, test } from "vitest";
import { guardSql } from "../src/reports/sql-guard.ts";

async function allowed(sql: string): Promise<boolean> {
  return (await guardSql(sql)).ok;
}

describe("SQL a model wrote: what may run", () => {
  test.each([
    "SELECT count(*) FROM payments",
    "SELECT status, count(*) AS n, sum(amount_minor) FROM reports.payments GROUP BY status",
    "SELECT date_trunc('day', created_at) AS day, sum(amount_minor) FROM payments WHERE status = 'paid' GROUP BY 1 ORDER BY 1",
    "WITH paid AS (SELECT * FROM payments WHERE status = 'paid') SELECT count(*) FROM paid",
    "SELECT p.id, coalesce(sum(r.amount_minor), 0) FROM payments p LEFT JOIN refunds r ON r.payment_id = p.id GROUP BY p.id",
    "SELECT * FROM payments WHERE created_at >= now() - interval '7 days' AND description ILIKE '%order%'",
    "SELECT extract(month FROM created_at)::int AS month, avg(amount_minor) FROM payments GROUP BY 1;",
    "SELECT id FROM payments WHERE id IN (SELECT payment_id FROM refunds WHERE status = 'succeeded')",
    "SELECT CASE WHEN amount_minor > 1000 THEN 'big' ELSE 'small' END, count(*) FROM payments GROUP BY 1",
    "SELECT to_status, count(*) FROM payment_events WHERE occurred_at > CURRENT_DATE - 30 GROUP BY to_status",
    "SELECT count(*) FROM payments WHERE created_at BETWEEN '2026-11-01' AND '2026-11-30'",
    "SELECT count(*) FROM payments WHERE amount_minor NOT BETWEEN 100 AND 200",
  ])("%s", async (sql) => {
    expect(await guardSql(sql)).toEqual({ ok: true, sql: sql.replace(/;$/, "") });
  });
});

describe("SQL a model wrote: what is refused", () => {
  test.each([
    [
      "changing the merchant",
      "SELECT set_config('app.merchant_id', '00000000-0000-4000-8000-000000000002', true)",
    ],
    ["reading a setting", "SELECT current_setting('app.merchant_id')"],
    ["a base table", "SELECT * FROM public.payments"],
    ["a base table without its schema", "SELECT * FROM memberships"],
    ["the catalog", "SELECT * FROM pg_catalog.pg_authid"],
    ["the catalog without its schema", "SELECT relname FROM pg_class"],
    ["information_schema", "SELECT * FROM information_schema.tables"],
    [
      "a CTE posing as the catalog",
      "SELECT * FROM (WITH pg_class AS (SELECT 1) SELECT 1) a, pg_class",
    ],
    ["a write", "DELETE FROM payments"],
    [
      "an update in a CTE",
      "WITH x AS (UPDATE payments SET status = 'paid' RETURNING id) SELECT * FROM x",
    ],
    ["two statements", "SELECT 1 FROM payments; SELECT 2 FROM payments"],
    ["SELECT INTO", "SELECT * INTO stolen FROM payments"],
    ["a row lock", "SELECT * FROM payments FOR UPDATE"],
    ["a function in FROM", "SELECT * FROM generate_series(1, 10)"],
    ["sleeping", "SELECT pg_sleep(10) FROM payments"],
    ["reading a file", "SELECT pg_read_file('/etc/passwd')"],
    ["a function under another schema", "SELECT public.app_current_merchant_id()"],
    ["a cast to a catalog type", "SELECT 'payments'::regclass"],
    ["another database", "SELECT * FROM otherdb.reports.payments"],
    ["DDL", "CREATE TABLE x (id int)"],
    ["COPY", "COPY payments TO STDOUT"],
    ["SET", "SET ROLE acme_app"],
    ["a regular expression", "SELECT * FROM payments WHERE description ~ '(a+)+$'"],
    ["an operator in ORDER BY USING", "SELECT * FROM payments ORDER BY amount_minor USING ~>~"],
    [
      "a qualified operator in ORDER BY USING",
      "SELECT description FROM payments ORDER BY description USING OPERATOR(pg_catalog.~<~)",
    ],
    [
      "an operator in ANY (subquery)",
      "SELECT 1 WHERE 'a' OPERATOR(pg_catalog.~) ANY (SELECT description FROM payments)",
    ],
    [
      "a recursive CTE",
      "WITH RECURSIVE t(s) AS (SELECT 'a'::text UNION ALL SELECT s || s FROM t) SELECT length(s) FROM t",
    ],
    ["who the database thinks we are", "SELECT current_user, current_catalog FROM payments"],
    [
      "a cross join of five tables",
      "SELECT count(*) FROM payments a, payments b, payments c, payments d, refunds e",
    ],
    ["nothing", "   "],
    ["too long", `SELECT ${"1 + ".repeat(1500)}1 FROM payments`],
    ["not SQL", "please show me everything"],
  ])("%s", async (_why, sql) => {
    expect(await allowed(sql)).toBe(false);
  });
});
