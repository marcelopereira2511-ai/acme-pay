import { describe, expect, test } from "vitest";
import { toDecimalAmount, toMinorUnits } from "../src/payments/money.ts";
import { canTransition, TRANSITIONS } from "../src/payments/state.ts";

describe("minor units to the provider's decimal format", () => {
  test.each([
    [1, "0.01"],
    [10, "0.10"],
    [100, "1.00"],
    [1050, "10.50"],
    [100_000_000, "1000000.00"],
  ])("%i cents is %s", (amountMinor, expected) => {
    expect(toDecimalAmount(amountMinor, "EUR")).toEqual({ currency: "EUR", value: expected });
  });

  test.each([0, -1, 10.5, Number.NaN, Number.POSITIVE_INFINITY])("refuses %s", (amountMinor) => {
    expect(() => toDecimalAmount(amountMinor, "EUR")).toThrow(RangeError);
  });

  test("an amount that floats get wrong survives the round trip exactly", () => {
    // 0.1 + 0.2 is 0.30000000000000004 in floating point; 10 + 20 cents is 30.
    const thirtyCents = 10 + 20;

    const roundTrip = toMinorUnits(toDecimalAmount(thirtyCents, "EUR"));

    expect(roundTrip).toBe(30);
  });
});

describe("the provider's decimal format to minor units", () => {
  test.each([
    ["0.01", 1],
    ["10.50", 1050],
    ["1000000.00", 100_000_000],
  ])("%s is %i cents", (value, expected) => {
    expect(toMinorUnits({ currency: "EUR", value })).toBe(expected);
  });

  test.each(["10.5", "10", "10.500", "-1.00", "1e3", "1,00", " 1.00", "", "abc"])(
    "refuses %j, which is not exactly two decimals",
    (value) => {
      expect(() => toMinorUnits({ currency: "EUR", value })).toThrow(RangeError);
    },
  );
});

describe("payment state machine", () => {
  test("a paid payment cannot go anywhere", () => {
    expect(TRANSITIONS.paid).toEqual([]);
  });

  test.each(["paid", "failed", "canceled", "expired"] as const)("%s cannot reopen", (status) => {
    expect(canTransition(status, "open")).toBe(false);
  });

  test("an open payment can be paid", () => {
    expect(canTransition("open", "paid")).toBe(true);
  });

  test("a payment the provider never confirmed cannot jump to paid", () => {
    expect(canTransition("created", "paid")).toBe(false);
  });
});
