import { describe, expect, it } from "vitest";
import { paymentFailure } from "../lib/payment-errors";

describe("paymentFailure", () => {
  it.each([
    [403, "forbidden", "edit", /role/],
    [403, "merchant_suspended", "edit", /suspended/],
    [400, "validation_error", "edit", /amount/],
    [429, "rate_limited", "edit", /wait/i],
    [422, "idempotency_key_reused", "fresh", /already used/],
    [422, "provider_rejected", "fresh", /refused/],
    [503, "provider_unavailable", "same", /not answering/],
    [409, "idempotency_in_progress", "same", /still being processed/],
    [403, "terms_not_accepted", "edit", /terms/],
    [403, "no_membership", "edit", /merchant/],
    [400, "merchant_required", "edit", /merchant/],
    [404, "not_found", "edit", /merchant/],
    [400, "idempotency_key_required", "fresh", /could not be sent/],
    [0, "preview_unavailable", "edit", /preview/],
  ] as const)("%s %s advises %s", (_status, code, next, words) => {
    const failure = paymentFailure(code);

    expect(failure.next).toBe(next);
    expect(failure.message).toMatch(words);
  });

  it("an answer that never came, or one nobody expected, may mean a payment exists: send the same request", () => {
    for (const code of ["network", "unreadable", "error", "whatever"]) {
      const failure = paymentFailure(code);

      expect(failure.next).toBe("same");
      expect(failure.message).toMatch(/could not be confirmed/);
    }
  });

  it("never shows what the API said, and does not find a code on the prototype", () => {
    const failure = paymentFailure("constructor");

    expect(failure.message).toMatch(/could not be confirmed/);
    expect(failure.next).toBe("same");
  });
});
