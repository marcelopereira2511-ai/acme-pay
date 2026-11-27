import { describe, expect, test } from "vitest";
import {
  formatMoney,
  formatRelative,
  inboxTone,
  label,
  paymentTone,
  refundTone,
} from "../lib/format";

describe("formatMoney", () => {
  test("renders minor units as a decimal currency amount", () => {
    expect(formatMoney(4200, "EUR")).toBe("€42.00");
    expect(formatMoney(5, "EUR")).toBe("€0.05");
    expect(formatMoney(0, "EUR")).toBe("€0.00");
  });
});

describe("status tones carry the plan's corrections", () => {
  test.each([
    ["paid", "positive"],
    ["open", "info"],
    ["pending", "pending"],
    ["failed", "danger"],
    // Grey, not red: an ordinary end, not a failure.
    ["expired", "neutral"],
    ["created", "neutral"],
  ] as const)("a %s payment is %s", (status, tone) => {
    expect(paymentTone(status)).toBe(tone);
  });

  test.each([
    ["succeeded", "positive"],
    ["pending", "pending"],
    ["failed", "danger"],
    ["created", "neutral"],
  ] as const)("a %s refund is %s", (status, tone) => {
    expect(refundTone(status)).toBe(tone);
  });

  test.each([
    ["processed", "positive"],
    ["received", "info"],
    ["failed", "danger"],
    // Grey: nothing to do, including a duplicate that was ignored.
    ["ignored", "neutral"],
  ] as const)("a %s inbox event is %s", (status, tone) => {
    expect(inboxTone(status)).toBe(tone);
  });

  test("an unknown status falls back to neutral, never to a failure colour", () => {
    expect(paymentTone("something_new")).toBe("neutral");
    expect(inboxTone("something_new")).toBe("neutral");
  });
});

describe("label", () => {
  test("uses the real account and domain names", () => {
    expect(label("provider_receivable")).toBe("Provider receivable");
    expect(label("merchant_balance")).toBe("Merchant balance");
    expect(label("payment_captured")).toBe("Capture");
    expect(label("payment_refunded")).toBe("Refund");
  });

  test("humanises an unknown snake_case term", () => {
    expect(label("no_matching_payment")).toBe("No matching payment");
  });
});

describe("formatRelative", () => {
  const now = Date.parse("2026-11-22T12:00:00Z");
  test.each([
    ["2026-11-22T11:59:40Z", "just now"],
    ["2026-11-22T11:45:00Z", "15m ago"],
    ["2026-11-22T09:00:00Z", "3h ago"],
    ["2026-11-20T12:00:00Z", "2d ago"],
  ])("%s → %s", (iso, expected) => {
    expect(formatRelative(iso, now)).toBe(expected);
  });
});
