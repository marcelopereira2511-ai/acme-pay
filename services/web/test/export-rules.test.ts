import { describe, expect, it } from "vitest";
import { canExport, EXPORT_KINDS, exportNotice, exportSearch } from "../lib/export-rules";
import type { PaymentFilters } from "../lib/payment-filters";

const NONE: PaymentFilters = { q: undefined, statuses: [], from: undefined, to: undefined };
const ALL: PaymentFilters = {
  q: "coffee & tea",
  statuses: ["open", "paid"],
  from: "2026-11-02",
  to: "2026-11-30",
};

describe("canExport", () => {
  it.each([
    ["owner", true],
    ["admin", true],
    ["analyst", true],
    ["developer", false],
    ["support", false],
  ] as const)("%s: %s", (role, allowed) => {
    expect(canExport(role)).toBe(allowed);
  });
});

describe("EXPORT_KINDS", () => {
  it("are the three files the API makes", () => {
    expect([...EXPORT_KINDS].sort()).toEqual(["ledger", "payments", "reconciliation"]);
  });
});

describe("exportSearch", () => {
  it("is nothing when nothing is filtered", () => {
    for (const kind of EXPORT_KINDS) {
      expect(exportSearch(kind, NONE)).toBe("");
    }
  });

  it.each(["payments", "reconciliation"] as const)(
    "carries every filter of the list to the %s file, encoded",
    (kind) => {
      const params = new URLSearchParams(exportSearch(kind, ALL));

      expect(params.get("q")).toBe("coffee & tea");
      expect(params.getAll("status")).toEqual(["open", "paid"]);
      expect(params.get("from")).toBe("2026-11-02");
      expect(params.get("to")).toBe("2026-11-30");
      expect(exportSearch(kind, ALL).startsWith("?")).toBe(true);
    },
  );

  it("carries only the dates to the ledger, which has no search and no statuses", () => {
    const params = new URLSearchParams(exportSearch("ledger", ALL));

    expect([...params.keys()].sort()).toEqual(["from", "to"]);
  });
});

describe("exportNotice", () => {
  it("says what the address says it was, for the exact values the route sets", () => {
    expect(exportNotice("too_large")).toMatch(/narrow/i);
    expect(exportNotice("failed")).toMatch(/could not/i);
    expect(exportNotice("forbidden")).toMatch(/role/i);
  });

  it("says nothing for anything else, whatever is put in the address", () => {
    for (const value of [undefined, "", "constructor", "<script>", ["too_large"], "TOO_LARGE"]) {
      expect(exportNotice(value as string | undefined)).toBeUndefined();
    }
  });
});
