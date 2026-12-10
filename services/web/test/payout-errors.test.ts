import { describe, expect, it } from "vitest";
import { payoutFailure } from "../lib/payout-errors";

describe("payoutFailure", () => {
  it.each([
    ["forbidden", "edit", /role/],
    ["merchant_suspended", "edit", /suspended/],
    ["insufficient_balance", "edit", /balance/],
    ["validation_error", "edit", /amount/],
    ["rate_limited", "edit", /wait/i],
    ["idempotency_key_reused", "fresh", /already used/],
    ["idempotency_key_required", "fresh", /could not be sent/],
    ["terms_not_accepted", "edit", /terms/],
    ["no_membership", "edit", /merchant/],
    ["merchant_required", "edit", /merchant/],
    ["not_found", "edit", /merchant/],
    ["preview_unavailable", "edit", /preview/],
  ] as const)("%s advises %s", (code, next, words) => {
    const failure = payoutFailure(code);

    expect(failure.next).toBe(next);
    expect(failure.message).toMatch(words);
  });

  it("marks the amount for a refusal about the amount, and for no other", () => {
    expect(payoutFailure("insufficient_balance").field).toBe("amount");
    expect(payoutFailure("validation_error").field).toBe("amount");
    expect(payoutFailure("forbidden").field).toBeUndefined();
  });

  it("an answer that never came, or one nobody expected, may mean a payout exists: send the same request", () => {
    for (const code of ["network", "unreadable", "error", "whatever", "idempotency_in_progress"]) {
      const failure = payoutFailure(code);

      expect(failure.next).toBe("same");
      expect(failure.message).toMatch(/could not be confirmed/);
    }
  });

  it("never shows what the API said, and does not find a code on the prototype", () => {
    for (const code of ["constructor", "__proto__", "toString"]) {
      expect(payoutFailure(code).next).toBe("same");
    }
  });
});
