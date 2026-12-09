import { readFileSync } from "node:fs";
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

// The form's limits are copies of the API's, and a copy drifts. These read the API's own source, as
// alert-messages.test.ts reads the Terraform, so a change on either side fails here.
describe("the limits are the API's", () => {
  const backend = (path: string) =>
    readFileSync(new URL(`../../backend/src/${path}`, import.meta.url), "utf8");

  it("takes euros only, at least 0.50", () => {
    const money = backend("payments/money.ts");

    expect(money).toMatch(/CURRENCIES = \["EUR"\] as const/);
    expect(money).toContain(`MIN_AMOUNT_MINOR = ${MIN_AMOUNT_MINOR};`);
  });

  it("takes a description of up to 255 characters, refusing control characters", () => {
    const route = backend("api/routes/payments.ts");

    expect(route).toContain(`MAX_KEY_LENGTH = ${MAX_DESCRIPTION_LENGTH};`);
    expect(route).toMatch(
      /description: z[\s\S]*?\.max\(MAX_KEY_LENGTH\)[\s\S]*?hasControlCharacter/,
    );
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
