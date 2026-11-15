import { describe, expect, test } from "vitest";
import type { Identity } from "../src/auth/identity.ts";
import { assertRecentSecondFactor, hasRecentSecondFactor } from "../src/auth/step-up.ts";
import { HttpError } from "../src/shared/errors.ts";

const NOW = new Date("2026-11-15T12:00:00Z");
const MAX_AGE_SECONDS = 300;

function identity(overrides: Partial<Identity>): Identity {
  return {
    userId: "9f1c1c1e-4b7e-4c58-9c0e-2f5f2a1d3b4c",
    assuranceLevel: "aal2",
    secondFactorVerifiedAt: NOW,
    ...overrides,
  };
}

function secondsBefore(seconds: number): Date {
  return new Date(NOW.getTime() - seconds * 1000);
}

describe("step-up", () => {
  test("allows a second factor verified a minute ago", () => {
    const caller = identity({ secondFactorVerifiedAt: secondsBefore(60) });

    expect(hasRecentSecondFactor(caller, NOW, MAX_AGE_SECONDS)).toBe(true);
  });

  test("allows a second factor verified exactly at the limit", () => {
    const caller = identity({ secondFactorVerifiedAt: secondsBefore(MAX_AGE_SECONDS) });

    expect(hasRecentSecondFactor(caller, NOW, MAX_AGE_SECONDS)).toBe(true);
  });

  test("refuses a second factor verified one second past the limit", () => {
    const caller = identity({ secondFactorVerifiedAt: secondsBefore(MAX_AGE_SECONDS + 1) });

    expect(hasRecentSecondFactor(caller, NOW, MAX_AGE_SECONDS)).toBe(false);
  });

  test("refuses a session that never verified a second factor", () => {
    const caller = identity({ assuranceLevel: "aal1", secondFactorVerifiedAt: undefined });

    expect(hasRecentSecondFactor(caller, NOW, MAX_AGE_SECONDS)).toBe(false);
  });

  test("refuses a single-factor session even if it carries a second-factor time", () => {
    const caller = identity({ assuranceLevel: "aal1" });

    expect(hasRecentSecondFactor(caller, NOW, MAX_AGE_SECONDS)).toBe(false);
  });

  test("refuses a verification time far in the future", () => {
    const caller = identity({ secondFactorVerifiedAt: secondsBefore(-3600) });

    expect(hasRecentSecondFactor(caller, NOW, MAX_AGE_SECONDS)).toBe(false);
  });

  test("throws step_up_required when the check fails", () => {
    const caller = identity({ assuranceLevel: "aal1", secondFactorVerifiedAt: undefined });

    const check = () => assertRecentSecondFactor(caller, NOW, MAX_AGE_SECONDS);

    expect(check).toThrow(HttpError);
    expect(check).toThrow(expect.objectContaining({ statusCode: 403, code: "step_up_required" }));
  });
});
