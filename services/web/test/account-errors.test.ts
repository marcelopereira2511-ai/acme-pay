import { describe, expect, it } from "vitest";
import { erasureFailure } from "../lib/account-errors";

function message(status: number, code: string) {
  const failure = erasureFailure(status, code);
  if (failure.kind !== "message") {
    throw new Error(`expected a message, got ${failure.kind}`);
  }
  return failure;
}

describe("erasureFailure", () => {
  it("sends a missing or stale second factor to the code screen, with no message", () => {
    expect(erasureFailure(403, "step_up_required")).toEqual({ kind: "step_up" });
  });

  it("tells a sole owner to hand the ownership over, and does not offer a retry", () => {
    const failure = message(409, "last_owner");

    expect(failure.message).toMatch(/only owner/i);
    expect(failure.message).toMatch(/team/i);
    expect(failure.retry).toBe(false);
  });

  it("says the data is already gone when only the login could not be deleted, and offers a retry", () => {
    const failure = message(502, "identity_deletion_failed");

    expect(failure.message).toMatch(/data was removed/i);
    expect(failure.retry).toBe(true);
  });

  it.each([
    [503, "erasure_unavailable", /not available/i],
    [429, "rate_limited", /too many/i],
    [0, "preview_unavailable", /preview/i],
  ])("has words for %i %s", (status, code, words) => {
    expect(message(status, code).message).toMatch(words);
  });

  it("treats anything else, and an answer that never came, as safe to try again", () => {
    for (const [status, code] of [
      [500, "internal_error"],
      [0, "network"],
      [418, "teapot"],
    ] as const) {
      const failure = message(status, code);

      expect(failure.retry).toBe(true);
      expect(failure.message).toMatch(/try again/i);
    }
  });

  it("does not find a message on the prototype for a code like 'constructor'", () => {
    const failure = message(400, "constructor");

    expect(failure.message).toMatch(/try again/i);
  });
});
