import { describe, expect, it } from "vitest";
import { hasRecentSecondFactor, SECOND_FACTOR_MAX_AGE_SECONDS } from "../lib/recent-second-factor";

const NOW_MS = Date.UTC(2026, 11, 7, 12, 0, 0);
const NOW_S = NOW_MS / 1000;

describe("hasRecentSecondFactor", () => {
  it("is true for an authenticator code entered a moment ago", () => {
    expect(hasRecentSecondFactor([{ method: "totp", timestamp: NOW_S - 10 }], NOW_MS)).toBe(true);
  });

  it("is true up to the window and false past it", () => {
    const edge = [{ method: "totp", timestamp: NOW_S - SECOND_FACTOR_MAX_AGE_SECONDS }];
    const past = [{ method: "totp", timestamp: NOW_S - SECOND_FACTOR_MAX_AGE_SECONDS - 1 }];

    expect(hasRecentSecondFactor(edge, NOW_MS)).toBe(true);
    expect(hasRecentSecondFactor(past, NOW_MS)).toBe(false);
  });

  it("takes the latest of several codes", () => {
    const amr = [
      { method: "totp", timestamp: NOW_S - 4000 },
      { method: "totp", timestamp: NOW_S - 20 },
    ];

    expect(hasRecentSecondFactor(amr, NOW_MS)).toBe(true);
  });

  it("does not count a password or an e-mail link as a second factor", () => {
    const amr = [
      { method: "password", timestamp: NOW_S - 5 },
      { method: "otp", timestamp: NOW_S - 5 },
      { method: "recovery", timestamp: NOW_S - 5 },
    ];

    expect(hasRecentSecondFactor(amr, NOW_MS)).toBe(false);
  });

  it("honours the window it is given", () => {
    const amr = [{ method: "totp", timestamp: NOW_S - 120 }];

    expect(hasRecentSecondFactor(amr, NOW_MS, 60)).toBe(false);
    expect(hasRecentSecondFactor(amr, NOW_MS, 600)).toBe(true);
  });

  it("does not believe a code from the future", () => {
    expect(hasRecentSecondFactor([{ method: "totp", timestamp: NOW_S + 3600 }], NOW_MS)).toBe(
      false,
    );
  });

  it("tolerates a little clock difference", () => {
    expect(hasRecentSecondFactor([{ method: "totp", timestamp: NOW_S + 5 }], NOW_MS)).toBe(true);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a string", "totp"],
    ["an object", { method: "totp", timestamp: NOW_S }],
    ["entries of the wrong shape", [{ method: 1, timestamp: "now" }]],
    ["an empty list", []],
    ["a non-finite time", [{ method: "totp", timestamp: Number.NaN }]],
  ])("is false for %s", (_label, amr) => {
    expect(hasRecentSecondFactor(amr, NOW_MS)).toBe(false);
  });
});
