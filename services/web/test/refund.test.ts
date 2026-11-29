import { describe, expect, it } from "vitest";
import {
  PAYMENT_STATUSES,
  type PaymentStatus,
  type Refund,
  type RefundStatus,
} from "../lib/api/types";
import { canRefund, refundableMinor } from "../lib/refund";

function refund(status: RefundStatus, amount: number): Refund {
  return {
    id: "re-1",
    payment_id: "pay-1",
    status,
    amount_minor: amount,
    currency: "EUR",
    reason: null,
    provider_refund_id: null,
    created_at: "2026-11-29T10:00:00.000Z",
    updated_at: "2026-11-29T10:00:00.000Z",
  };
}

function payment(status: PaymentStatus, amount: number, refunds: Refund[] = []) {
  return { status, amount_minor: amount, refunds };
}

describe("refundableMinor", () => {
  it("is the whole amount of a paid payment with no refunds", () => {
    expect(refundableMinor(payment("paid", 10_000))).toBe(10_000);
  });

  it("holds back what a pending or succeeded refund already took, and ignores a failed one", () => {
    const refunds = [refund("succeeded", 3000), refund("pending", 2000), refund("failed", 5000)];

    expect(refundableMinor(payment("paid", 10_000, refunds))).toBe(5000);
  });

  it("counts a refund that has not reached the provider yet, as the API does", () => {
    expect(refundableMinor(payment("paid", 1000, [refund("created", 400)]))).toBe(600);
  });

  it.each(PAYMENT_STATUSES.filter((status) => status !== "paid"))(
    "is zero for a payment that is %s",
    (status) => {
      expect(refundableMinor(payment(status, 10_000))).toBe(0);
    },
  );

  it("is zero, never negative, when refunds add up to more than the payment", () => {
    expect(refundableMinor(payment("paid", 1000, [refund("succeeded", 1500)]))).toBe(0);
  });
});

describe("canRefund", () => {
  it.each([
    ["owner", true],
    ["admin", true],
    ["developer", false],
    ["analyst", false],
    ["support", false],
  ] as const)("role %j: %s", (role, allowed) => {
    expect(canRefund(role)).toBe(allowed);
  });
});
