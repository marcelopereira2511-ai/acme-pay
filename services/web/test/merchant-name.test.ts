import { describe, expect, it } from "vitest";
import { parseMerchantName } from "../lib/merchant-name";

describe("the name of a new merchant", () => {
  it("is trimmed", () => {
    expect(parseMerchantName("  Acme Coffee  ")).toEqual({ ok: true, name: "Acme Coffee" });
  });

  it("may be exactly 200 characters long", () => {
    expect(parseMerchantName("a".repeat(200))).toEqual({ ok: true, name: "a".repeat(200) });
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["only spaces", "   "],
    ["201 characters", "a".repeat(201)],
    ["holding a NUL", "Acme\u0000Coffee"],
    ["holding a line break", "Acme\nCoffee"],
    ["holding a C1 control", "Acme\u0085Coffee"],
    ["only an invisible character", "​"],
    ["holding a right-to-left override", "Acme‮eeffoC"],
    ["holding a line separator", "Acme Coffee"],
  ])("is refused when %s, with a message to show", (_label, raw) => {
    const result = parseMerchantName(raw);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.message.length).toBeGreaterThan(0);
  });
});
