import { describe, expect, it } from "vitest";
import { PAYMENT_STATUSES } from "../lib/api/types";
import { canOpenCheckout } from "../lib/checkout";

describe("when the checkout link is worth showing", () => {
  it("is offered while the payment waits for the customer", () => {
    expect(canOpenCheckout("open")).toBe(true);
  });

  it.each(PAYMENT_STATUSES.filter((status) => status !== "open"))(
    "is not offered once the payment is %s",
    (status) => {
      expect(canOpenCheckout(status)).toBe(false);
    },
  );
});
