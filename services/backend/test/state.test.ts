import { describe, expect, test } from "vitest";
import { canTransition, TRANSITIONS } from "../src/payments/state.ts";

describe("payment state machine", () => {
  test.each(["paid", "failed", "expired"] as const)("%s is final", (status) => {
    expect(TRANSITIONS[status]).toEqual([]);
  });

  test.each(["paid", "failed", "expired"] as const)("%s cannot reopen", (status) => {
    expect(canTransition(status, "open")).toBe(false);
  });

  test("an open payment can be paid", () => {
    expect(canTransition("open", "paid")).toBe(true);
  });

  test("a payment that settles later goes through pending", () => {
    expect(canTransition("open", "pending")).toBe(true);
    expect(canTransition("pending", "paid")).toBe(true);
    expect(canTransition("pending", "failed")).toBe(true);
  });

  test("a payment the provider never confirmed cannot jump to paid", () => {
    expect(canTransition("created", "paid")).toBe(false);
  });

  test("a pending payment cannot go back to open", () => {
    expect(canTransition("pending", "open")).toBe(false);
  });
});
