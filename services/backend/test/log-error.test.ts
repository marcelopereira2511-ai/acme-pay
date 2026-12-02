import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { describe, expect, test } from "vitest";
import { loadConfig } from "../src/shared/config.ts";
import { describeError } from "../src/shared/log-error.ts";
import { buildServer } from "../src/shared/server.ts";

const LEAKED_VALUE = "cs_test_a1B2c3D4e5F6g7H8";
const DESCRIPTION = "Order 2001 for Jane Doe, 12 Example Street";

function uniqueViolation(): pg.DatabaseError {
  const error = new pg.DatabaseError(
    'duplicate key value violates unique constraint "payments_provider_payment_id_key"',
    0,
    "error",
  );
  error.code = "23505";
  error.constraint = "payments_provider_payment_id_key";
  error.table = "payments";
  error.schema = "public";
  error.detail = `Key (provider_payment_id)=(${LEAKED_VALUE}) already exists.`;
  return error;
}

function checkViolation(): pg.DatabaseError {
  const error = new pg.DatabaseError(
    'new row for relation "payments" violates check constraint "payments_amount_positive"',
    0,
    "error",
  );
  error.code = "23514";
  error.constraint = "payments_amount_positive";
  error.table = "payments";
  error.detail = `Failing row contains (1, ${DESCRIPTION}, -5).`;
  error.where = `PL/pgSQL function something() line 3, ${DESCRIPTION}`;
  return error;
}

describe("describeError", () => {
  test("keeps what finds the problem in a Postgres error and drops the key and values", () => {
    const described = describeError(uniqueViolation());

    expect(described).toMatchObject({
      name: "error",
      code: "23505",
      constraint: "payments_provider_payment_id_key",
      table: "payments",
    });
    expect(JSON.stringify(described)).not.toContain(LEAKED_VALUE);
  });

  test("drops the failing row of a check violation, including the free-text description", () => {
    const described = describeError(checkViolation());

    expect(described.code).toBe("23514");
    expect(JSON.stringify(described)).not.toContain(DESCRIPTION);
  });

  test("keeps the message and stack of an ordinary error so a bug can still be found", () => {
    const described = describeError(new Error("boom"));

    expect(described.message).toBe("boom");
    expect(described.stack).toContain("boom");
  });

  test("holds back the message and stack of a database error, which can quote an input", () => {
    const error = new pg.DatabaseError(
      'invalid input syntax for type uuid: "Jane Doe, 12 Example Street"',
      0,
      "error",
    );
    error.code = "22P02";

    const described = describeError(error);

    expect(described.code).toBe("22P02");
    expect(JSON.stringify(described)).not.toContain("Jane Doe");
  });

  test("keeps the message of our own trigger exceptions, which say which rule broke", () => {
    const error = new pg.DatabaseError("refunds of payment p1 would exceed its amount", 0, "error");
    error.code = "P0001";

    expect(describeError(error).message).toContain("would exceed its amount");
  });

  test("copes with something that is not an error", () => {
    expect(describeError("boom")).toEqual({ name: "NonError", message: "unknown error" });
    expect(describeError(undefined)).toEqual({ name: "NonError", message: "unknown error" });
  });

  test("keeps the message of a Node system error whose code merely looks like five capitals", () => {
    const error = Object.assign(new Error("operation not permitted"), { code: "EPERM" });

    expect(describeError(error).message).toBe("operation not permitted");
  });

  test("ignores a code that is not a string", () => {
    const error = Object.assign(new Error("odd"), { code: 42 });

    expect(describeError(error).code).toBeUndefined();
  });
});

describe("the unhandled-error handler", () => {
  test("logs the allow-list of a Postgres error, never its detail", async () => {
    const app = buildServer("api", loadConfig({ NODE_ENV: "test" }));
    const logged: unknown[][] = [];
    app.addHook("onRequest", async (request) => {
      request.log.error = ((...args: unknown[]) => {
        logged.push(args);
      }) as typeof request.log.error;
    });
    app.get("/boom", async () => {
      throw uniqueViolation();
    });

    const response = await app.inject({ method: "GET", url: "/boom" });
    await app.close();

    expect(response.statusCode).toBe(500);
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged)).not.toContain(LEAKED_VALUE);
    expect(JSON.stringify(logged)).toContain("payments_provider_payment_id_key");
  });
});

describe("no log site passes a whole error object", () => {
  function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        return sourceFiles(path);
      }
      return entry.name.endsWith(".ts") ? [path] : [];
    });
  }

  test("nothing in src logs under the `err` key, which pino serializes with every field", () => {
    const offenders = sourceFiles(fileURLToPath(new URL("../src", import.meta.url))).filter(
      (file) => /\berr:\s/.test(readFileSync(file, "utf8")),
    );

    expect(offenders).toEqual([]);
  });
});
