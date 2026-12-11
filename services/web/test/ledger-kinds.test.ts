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
// added to the database (migration 0020) and not to the dashboard's schema, and a paid payment
// with a dispute could not be opened until the first real one in the cloud showed it.
describe("the kinds of ledger entry", () => {
  function kindsAllowedByTheLatestMigration(): string[] {
    const folder = new URL("../../backend/migrations/", import.meta.url);
    const files = readdirSync(folder)
      .filter((name) => name.endsWith(".sql"))
      .sort();
    let latest: string[] | undefined;
    for (const name of files) {
      const text = readFileSync(new URL(name, folder), "utf8");
      const found = /ledger_transactions_kind_check\s+CHECK\s*\(kind IN \(([^)]*)\)/.exec(text);
      if (found?.[1] !== undefined) {
        latest = [...found[1].matchAll(/'([a-z_]+)'/g)].map((match) => match[1] as string);
      }
    }
    return latest ?? [];
  }

  it("are the ones the database allows", () => {
    const database = kindsAllowedByTheLatestMigration();

    expect(database.length).toBeGreaterThan(0);
    expect([...ledgerEntrySchema.shape.kind.options].sort()).toEqual([...database].sort());
  });
});
