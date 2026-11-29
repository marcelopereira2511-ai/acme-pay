import { describe, expect, it } from "vitest";
import { amountInputValue, parseMoneyInput } from "../lib/money-input";

describe("parseMoneyInput", () => {
  it.each([
    ["10.50", 1050],
    ["10,50", 1050],
    ["10,5", 1050],
    ["10", 1000],
    ["0.01", 1],
    ["0,99", 99],
    ["  7  ", 700],
    ["007", 700],
    ["1000000", 100_000_000],
  ])("reads %j as %i minor units of euro", (text, expected) => {
    expect(parseMoneyInput(text, "EUR")).toBe(expected);
  });

  it.each([
    "",
    "   ",
    "0",
    "0.00",
    "-5",
    "+5",
    "1e3",
    "abc",
    "10.",
    ".50",
    "1,000.00",
    "1 000",
    "10.505",
    "10.5.0",
    "€10",
    "10 EUR",
    "1000000.01",
    "99999999999999999999",
    "１０",
    "１０.５０",
  ])("refuses %j", (text) => {
    expect(parseMoneyInput(text, "EUR")).toBeUndefined();
  });

  it("follows the currency's own exponent", () => {
    expect(parseMoneyInput("500", "JPY")).toBe(500);
    expect(parseMoneyInput("5.5", "JPY")).toBeUndefined();
    expect(parseMoneyInput("1.234", "KWD")).toBe(1234);
  });

  it("honours the limit for a currency with no decimals and one with three", () => {
    expect(parseMoneyInput("100000000", "JPY")).toBe(100_000_000);
    expect(parseMoneyInput("100000001", "JPY")).toBeUndefined();
    expect(parseMoneyInput("100000.000", "KWD")).toBe(100_000_000);
    expect(parseMoneyInput("100000.001", "KWD")).toBeUndefined();
  });

  it("will not guess whether a comma before three digits is a decimal or a thousands mark", () => {
    // 1,234 KWD is either 1.234 or 1234.000: a thousandfold difference.
    expect(parseMoneyInput("1,234", "KWD")).toBeUndefined();
    expect(parseMoneyInput("1.234", "KWD")).toBe(1234);
  });
});

describe("amountInputValue", () => {
  it.each([
    [1050, "EUR", "10.50"],
    [5, "EUR", "0.05"],
    [100, "EUR", "1.00"],
    [100_000_000, "EUR", "1000000.00"],
    [500, "JPY", "500"],
    [1234, "KWD", "1.234"],
  ])("writes %i minor units of %s as %j", (minor, currency, expected) => {
    expect(amountInputValue(minor, currency)).toBe(expected);
  });

  it.each(["EUR", "JPY", "KWD"])(
    "is undone by parseMoneyInput for %s, so the field starts with a value it accepts",
    (currency) => {
      for (const minor of [1, 5, 99, 100, 1050, 123_456, 99_999_999, 100_000_000]) {
        expect(parseMoneyInput(amountInputValue(minor, currency), currency)).toBe(minor);
      }
    },
  );
});
