import { describe, expect, it } from "vitest";
import {
  canCreatePayment,
  MAX_DESCRIPTION_LENGTH,
  MIN_AMOUNT_MINOR,
  PAYMENT_CURRENCY,
  parseDescription,
} from "../lib/payment-create";

describe("canCreatePayment", () => {
  it.each([
    ["owner", true],
    ["admin", true],
    ["developer", true],
    ["analyst", false],
    ["support", false],
  ] as const)("%s: %s", (role, allowed) => {
    expect(canCreatePayment(role)).toBe(allowed);
  });
});

describe("the limits mirror the API's", () => {
  it("is euros only, at least fifty cents, with a description of up to 255 characters", () => {
    expect(PAYMENT_CURRENCY).toBe("EUR");
    expect(MIN_AMOUNT_MINOR).toBe(50);
    expect(MAX_DESCRIPTION_LENGTH).toBe(255);
  });
});

describe("parseDescription", () => {
  it("trims what was typed", () => {
    expect(parseDescription("  Order 42 ")).toEqual({ ok: true, description: "Order 42" });
  });

  it.each([
    ["nothing", undefined],
    ["only spaces", "   "],
    ["a line break inside", "Order\n42"],
    ["a right-to-left override", "Order \u202e42"],
    ["a NUL", "Order\u000042"],
    ["256 characters", "x".repeat(256)],
  ])("refuses %s", (_label, text) => {
    expect(parseDescription(text).ok).toBe(false);
  });

  it("takes exactly 255", () => {
    expect(parseDescription("x".repeat(255)).ok).toBe(true);
  });
});
