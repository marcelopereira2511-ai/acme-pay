import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

// The client is server-only and reads the Supabase session; both are stubbed so the test
// exercises only how a payment's detail is read from the API's answer.
vi.mock("server-only", () => ({}));
vi.mock("../lib/env", () => ({ apiUrl: "http://api.test", usePreviewFixtures: false }));
vi.mock("../lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: "test-token" } } }) },
  }),
}));

import { getPaymentDetail } from "../lib/api/client";
import { samplePaymentDetail, samplePayments } from "../lib/api/fixtures";
import { ledgerEntrySchema } from "../lib/api/types";

const MERCHANT_ID = "00000000-0000-4000-8000-000000000001";
const DISPUTED = "11111111-1111-4111-8111-111111111111";

afterEach(() => {
  vi.unstubAllGlobals();
});

function entry(kind: string, direction: "debit" | "credit", account: string) {
  return {
    transaction_id: "5f0b2c1e-0000-4000-8000-000000000009",
    kind,
    account,
    direction,
    amount_minor: 1200,
    currency: "EUR",
    created_at: "2026-12-11T17:13:00Z",
  };
}

describe("the detail of a payment that has been disputed", () => {
  it("opens, instead of failing on the ledger entries of the dispute", async () => {
    const paid = samplePayments.find((payment) => payment.status === "paid");
    const detail = paid && samplePaymentDetail(paid.id);
    expect(detail).toBeDefined();
    const body = {
      data: {
        ...detail,
        id: DISPUTED,
        ledger_entries: [
          entry("payment_captured", "debit", "provider_receivable"),
          entry("payment_captured", "credit", "merchant_balance"),
          entry("dispute_withdrawn", "debit", "merchant_balance"),
          entry("dispute_withdrawn", "credit", "provider_receivable"),
          entry("dispute_reinstated", "debit", "provider_receivable"),
          entry("dispute_reinstated", "credit", "merchant_balance"),
        ],
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
    );

    const opened = await getPaymentDetail(MERCHANT_ID, DISPUTED);

    expect(opened?.ledger_entries.map((row) => row.kind)).toEqual(
      expect.arrayContaining(["dispute_withdrawn", "dispute_reinstated"]),
    );
  });
});

// The kinds the dashboard accepts must be the kinds the database allows: the dispute entries were
// added to the database (migration 0020) and not to the dashboard's schema, and a payment with a
// dispute could not be opened until the first real one in the cloud showed it.
const CONSTRAINT = "ledger_transactions_kind_check";
const ADD_CONSTRAINT = new RegExp(
  `ADD\\s+CONSTRAINT\\s+${CONSTRAINT}\\s+CHECK\\s*\\(\\s*kind\\s+IN\\s*\\(([^)]*)\\)`,
  "g",
);

/**
 * The kinds a migration's up section allows, or `undefined` when it does not touch the
 * constraint. A migration that does touch it in a layout this does not read throws: it must
 * never be skipped, or the comparison would go on with an older list and pass.
 */
export function kindsAddedByMigration(text: string): string[] | undefined {
  const up = text.split(/^-- Down Migration\s*$/m)[0] ?? "";
  if (!new RegExp(`ADD\\s+CONSTRAINT\\s+${CONSTRAINT}`).test(up)) {
    return undefined;
  }
  const lists = [...up.matchAll(ADD_CONSTRAINT)];
  const last = lists.at(-1)?.[1];
  if (last === undefined) {
    throw new Error(`a migration adds ${CONSTRAINT} in a layout this test cannot read`);
  }
  return [...last.matchAll(/'([a-z_]+)'/g)].flatMap((found) => (found[1] ? [found[1]] : []));
}

describe("reading the kinds out of a migration", () => {
  it("reads the list a migration adds, and not the one of its down section", () => {
    const text = [
      "-- Up Migration",
      "ALTER TABLE ledger_transactions DROP CONSTRAINT ledger_transactions_kind_check;",
      "ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_kind_check",
      "  CHECK (kind IN ('a_kind',",
      "                  'another_kind'));",
      "-- Down Migration",
      "ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_kind_check",
      "  CHECK (kind IN ('only_old'));",
    ].join("\n");

    expect(kindsAddedByMigration(text)).toEqual(["a_kind", "another_kind"]);
  });

  it("ignores a migration that does not touch the constraint", () => {
    expect(kindsAddedByMigration("-- Up Migration\nCREATE TABLE x (id int);")).toBeUndefined();
  });

  it("refuses a layout it cannot read, instead of skipping the migration", () => {
    const text =
      "-- Up Migration\nALTER TABLE t ADD CONSTRAINT ledger_transactions_kind_check CHECK (kind = ANY (ARRAY['a', 'b']));";

    expect(() => kindsAddedByMigration(text)).toThrow("layout this test cannot read");
  });
});

describe("the kinds of ledger entry", () => {
  function kindsAllowedByTheLatestMigration(): string[] {
    const folder = new URL("../../backend/migrations/", import.meta.url);
    const files = readdirSync(folder)
      .filter((name) => name.endsWith(".sql"))
      .sort();
    let latest: string[] = [];
    for (const name of files) {
      const kinds = kindsAddedByMigration(readFileSync(new URL(name, folder), "utf8"));
      if (kinds !== undefined) {
        latest = kinds;
      }
    }
    return latest;
  }

  it("are the ones the database allows", () => {
    const database = kindsAllowedByTheLatestMigration();

    expect(database.length).toBeGreaterThan(0);
    expect([...ledgerEntrySchema.shape.kind.options].sort()).toEqual([...database].sort());
  });
});
