import { describe, expect, test } from "vitest";
import type { Identity } from "../src/auth/identity.ts";
import {
  assertRecentPassword,
  assertRecentSecondFactor,
  hasRecentPassword,
  hasRecentSecondFactor,
} from "../src/auth/step-up.ts";
import { HttpError } from "../src/shared/errors.ts";

const NOW = new Date("2026-11-15T12:00:00Z");
const MAX_AGE_SECONDS = 300;

function identity(overrides: Partial<Identity>): Identity {
  return {
    userId: "9f1c1c1e-4b7e-4c58-9c0e-2f5f2a1d3b4c",
    assuranceLevel: "aal2",
    secondFactorVerifiedAt: NOW,
    passwordVerifiedAt: NOW,
    sessionStartedAt: NOW,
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

describe("a recent password", () => {
  test("allows a password verified a minute ago, whatever the assurance level", () => {
    const caller = identity({
      assuranceLevel: "aal1",
      secondFactorVerifiedAt: undefined,
      passwordVerifiedAt: secondsBefore(60),
    });

    expect(hasRecentPassword(caller, NOW, MAX_AGE_SECONDS)).toBe(true);
  });

  test("allows a password verified exactly at the limit and refuses one a second past it", () => {
    expect(
      hasRecentPassword(
        identity({ passwordVerifiedAt: secondsBefore(MAX_AGE_SECONDS) }),
        NOW,
        MAX_AGE_SECONDS,
      ),
    ).toBe(true);
    expect(
      hasRecentPassword(
        identity({ passwordVerifiedAt: secondsBefore(MAX_AGE_SECONDS + 1) }),
        NOW,
        MAX_AGE_SECONDS,
      ),
    ).toBe(false);
  });

  test("refuses a session that never used a password (a link, say)", () => {
    expect(
      hasRecentPassword(identity({ passwordVerifiedAt: undefined }), NOW, MAX_AGE_SECONDS),
    ).toBe(false);
  });

  test("refuses a time far in the future", () => {
    expect(
      hasRecentPassword(
        identity({ passwordVerifiedAt: secondsBefore(-3600) }),
        NOW,
        MAX_AGE_SECONDS,
      ),
    ).toBe(false);
  });

  test("a recent second factor is not a recent password", () => {
    const caller = identity({ passwordVerifiedAt: secondsBefore(MAX_AGE_SECONDS + 60) });

    expect(hasRecentSecondFactor(caller, NOW, MAX_AGE_SECONDS)).toBe(true);
    expect(hasRecentPassword(caller, NOW, MAX_AGE_SECONDS)).toBe(false);
  });

  test("throws password_required when the check fails", () => {
    const caller = identity({ passwordVerifiedAt: undefined });

    const check = () => assertRecentPassword(caller, NOW, MAX_AGE_SECONDS);

    expect(check).toThrow(HttpError);
    expect(check).toThrow(expect.objectContaining({ statusCode: 403, code: "password_required" }));
  });
});
