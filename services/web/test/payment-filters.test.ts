import { describe, expect, it } from "vitest";
import {
  filtersToApiQuery,
  filtersToSearch,
  hasFilters,
  type PaymentFilters,
  parsePaymentFilters,
} from "../lib/payment-filters";

const NONE: PaymentFilters = { q: undefined, statuses: [], from: undefined, to: undefined };

/** What Next hands a page: a value, or a list when a key repeats. */
function asSearchParams(search: string): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  for (const [key, value] of new URLSearchParams(search)) {
    const held = result[key];
    result[key] = held === undefined ? value : [...(Array.isArray(held) ? held : [held]), value];
  }
  return result;
}

describe("parsePaymentFilters", () => {
  it("is nothing for an address with no filter in it", () => {
    expect(parsePaymentFilters({})).toEqual(NONE);
    expect(hasFilters(parsePaymentFilters({}))).toBe(false);
  });

  it("trims the search, and drops one that is blank", () => {
    expect(parsePaymentFilters({ q: "  coffee  " }).q).toBe("coffee");
    expect(parsePaymentFilters({ q: "   " }).q).toBeUndefined();
  });

  it("cuts a search at the longest the API takes", () => {
    expect(parsePaymentFilters({ q: "a".repeat(300) }).q).toHaveLength(100);
  });

  it("takes the first of a key that is repeated", () => {
    expect(parsePaymentFilters({ q: ["first", "second"] }).q).toBe("first");
  });

  it("takes one status or several, in the order the screens list them", () => {
    expect(parsePaymentFilters({ status: "paid" }).statuses).toEqual(["paid"]);
    expect(parsePaymentFilters({ status: ["expired", "open"] }).statuses).toEqual([
      "open",
      "expired",
    ]);
  });

  it("drops a status that does not exist, and one that is repeated", () => {
    expect(parsePaymentFilters({ status: ["bogus", "paid", "paid"] }).statuses).toEqual(["paid"]);
  });

  it("keeps a date that is a real day and drops one that is not", () => {
    expect(parsePaymentFilters({ from: "2026-11-02", to: "2026-11-30" })).toMatchObject({
      from: "2026-11-02",
      to: "2026-11-30",
    });
    for (const bad of [
      "2026-13-45",
      "2026-02-30",
      "yesterday",
      "2026-1-2",
      "",
      "2026-11-02T10:00",
    ]) {
      expect(parsePaymentFilters({ from: bad, to: bad })).toMatchObject({
        from: undefined,
        to: undefined,
      });
    }
  });

  it("drops a last day the API could not be asked about the day after", () => {
    expect(parsePaymentFilters({ to: "9999-12-31" }).to).toBeUndefined();
    expect(parsePaymentFilters({ to: "2200-01-01" }).to).toBeUndefined();
    expect(parsePaymentFilters({ from: "0000-01-01" }).from).toBeUndefined();
    expect(parsePaymentFilters({ to: "2199-12-31" }).to).toBe("2199-12-31");
  });

  it("drops a search with a control character", () => {
    expect(parsePaymentFilters({ q: "a\u0000b" }).q).toBeUndefined();
  });

  it("says a filter is active when any is set", () => {
    expect(hasFilters(parsePaymentFilters({ q: "x" }))).toBe(true);
    expect(hasFilters(parsePaymentFilters({ status: "paid" }))).toBe(true);
    expect(hasFilters(parsePaymentFilters({ from: "2026-11-02" }))).toBe(true);
    expect(hasFilters(parsePaymentFilters({ to: "2026-11-02" }))).toBe(true);
  });
});

describe("filtersToApiQuery", () => {
  it("is empty when there is no filter", () => {
    expect(filtersToApiQuery(NONE)).toEqual({});
  });

  it("joins the statuses and gives the dates as moments in UTC", () => {
    const query = filtersToApiQuery({
      q: "coffee",
      statuses: ["open", "paid"],
      from: "2026-11-02",
      to: "2026-11-03",
    });

    expect(query).toEqual({
      q: "coffee",
      status: "open,paid",
      created_from: "2026-11-02T00:00:00.000Z",
      // The last day is included, so the range ends where the next day starts.
      created_before: "2026-11-04T00:00:00.000Z",
    });
  });

  it.each([
    ["2026-11-30", "2026-12-01T00:00:00.000Z"],
    ["2026-12-31", "2027-01-01T00:00:00.000Z"],
    ["2028-02-28", "2028-02-29T00:00:00.000Z"],
    ["2028-02-29", "2028-03-01T00:00:00.000Z"],
  ])("ends the range after %s at %s", (to, expected) => {
    expect(filtersToApiQuery({ ...NONE, to }).created_before).toBe(expected);
  });
});

describe("filtersToSearch", () => {
  it("is empty when there is nothing to say", () => {
    expect(filtersToSearch(NONE, undefined)).toBe("");
  });

  it("carries the filters, with the cursor of the next page", () => {
    const search = filtersToSearch(
      { q: "a&b=c", statuses: ["open", "paid"], from: "2026-11-02", to: undefined },
      "abc-DEF_1",
    );

    expect(search.startsWith("?")).toBe(true);
    expect(asSearchParams(search)).toEqual({
      q: "a&b=c",
      status: ["open", "paid"],
      from: "2026-11-02",
      cursor: "abc-DEF_1",
    });
  });

  it("reads back as the same filters", () => {
    const filters: PaymentFilters = {
      q: "100% café",
      statuses: ["created", "expired"],
      from: "2026-01-31",
      to: "2026-02-01",
    };

    expect(parsePaymentFilters(asSearchParams(filtersToSearch(filters, undefined)))).toEqual(
      filters,
    );
  });
});
