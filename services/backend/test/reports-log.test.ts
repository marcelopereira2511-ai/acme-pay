import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// The test configuration turns the logger off, so a log line cannot be captured. What can be
// checked is the source: a refused generated query logs the fixed alert message and nothing the
// model wrote. The refusal's reason quotes function, type, operator and table names taken from
// the model's SQL (`reports/sql-guard.ts`), which is why it is not logged (threat model, L1).
const ROUTE = fileURLToPath(new URL("../src/api/routes/reports.ts", import.meta.url));

describe("the report questions route's log", () => {
  const source = readFileSync(ROUTE, "utf8");

  test("a refused query logs the alert message alone", () => {
    expect(source).toContain("request.log.warn(ALERT_MESSAGES.queryRefused)");
  });

  test("no log call in the route carries a query or the guard's reason", () => {
    const calls = source.match(/request\.log\.\w+\([^;]*\);/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call).not.toMatch(/reason|\bsql\b|guarded|proposal/);
    }
  });
});
