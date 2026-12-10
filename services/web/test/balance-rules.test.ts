import { describe, expect, it } from "vitest";
import { canPayOut, canSeeBalance, canSeeDisputes, parsePayoutAmount } from "../lib/balance-rules";

describe("who is offered what", () => {
  it.each([
    ["owner", true, true, true],
    ["admin", true, true, true],
    ["analyst", true, false, true],
    ["developer", false, false, false],
    ["support", false, false, true],
  ] as const)("%s: balance %s, pay out %s, disputes %s", (role, balance, payOut, disputes) => {
    expect(canSeeBalance(role)).toBe(balance);
    expect(canPayOut(role)).toBe(payOut);
    expect(canSeeDisputes(role)).toBe(disputes);
  });
});

describe("parsePayoutAmount", () => {
  it.each([
    ["10.50", 1050],
    ["0.01", 1],
    [" 7 ", 700],
    ["12,5", 1250],
    ["1000000", 100_000_000],
  ])("reads %s as %s minor units", (text, minor) => {
    expect(parsePayoutAmount(text)).toBe(minor);
  });

  it.each(["", "ten", "0", "0.00", "-5", "1.234", "1,234", "1e3", "€5", "1000000.01"])(
    "refuses %s",
    (text) => {
      expect(parsePayoutAmount(text)).toBeUndefined();
    },
  );
});
