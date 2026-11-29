import { describe, expect, it } from "vitest";
import { refundFailure } from "../lib/refund-errors";

function message(status: number, code: string) {
  const failure = refundFailure(status, code);
  if (failure.kind !== "message") {
    throw new Error(`expected a message, got ${failure.kind}`);
  }
  return failure;
}

describe("refundFailure", () => {
  it("sends a missing second factor to the code screen, not to an error", () => {
    expect(refundFailure(403, "step_up_required")).toEqual({ kind: "step_up" });
  });

  it.each([
    [403, "forbidden", /role/i],
    [409, "payment_not_refundable", /paid/i],
    [422, "refund_exceeds_payment", /left/i],
    [422, "provider_rejected", /refused/i],
    [422, "idempotency_key_reused", /different refund/i],
    [503, "provider_unavailable", /not answering/i],
    [429, "rate_limited", /too many/i],
    [400, "validation_error", /amount/i],
    [404, "not_found", /not found/i],
  ])("says what happened for %i %s", (status, code, expected) => {
    expect(message(status, code).message).toMatch(expected);
  });

  describe("what to do with the key and the form", () => {
    it.each([
      ["forbidden", 403],
      ["payment_not_refundable", 409],
      ["refund_exceeds_payment", 422],
      ["rate_limited", 429],
      ["validation_error", 400],
      ["not_found", 404],
    ])("%s created nothing: keep the key and let the person edit", (code, status) => {
      expect(message(status, code).next).toBe("edit");
    });

    it.each([
      ["provider_rejected", 422],
      ["idempotency_key_reused", 422],
    ])("%s used the key up: the next attempt needs a new one", (code, status) => {
      expect(message(status, code).next).toBe("fresh");
    });

    it.each([
      ["provider_unavailable", 503],
      ["internal_error", 500],
      ["network", 0],
      ["something_new", 418],
    ])(
      "%s may have made a refund: only the identical request may be sent again",
      (code, status) => {
        expect(message(status, code).next).toBe("same");
      },
    );
  });

  it("marks the amount field when the message is about the amount", () => {
    expect(message(422, "refund_exceeds_payment").field).toBe("amount");
    expect(message(400, "validation_error").field).toBe("amount");
    expect(message(422, "provider_rejected").field).toBeUndefined();
  });

  it("tells the person a retry cannot refund twice when the provider is down", () => {
    expect(message(503, "provider_unavailable").message).toMatch(/twice/i);
  });

  it("does not guess at an unknown failure, and says how to find out", () => {
    const failure = message(500, "internal_error");

    expect(failure.message).toMatch(/could not be confirmed/i);
    expect(failure.message).toMatch(/refunds list/i);
  });

  it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])(
    "treats the code %j as unknown, not as something found on the prototype",
    (code) => {
      const failure = message(500, code);

      expect(typeof failure.message).toBe("string");
      expect(failure.next).toBe("same");
    },
  );
});
