import { describe, expect, it } from "vitest";
import { ROLES } from "../lib/api/types";
import { canRetryWebhook, isRetryable, shortEventId } from "../lib/webhook-rules";

describe("canRetryWebhook", () => {
  it.each([
    ["owner", true],
    ["admin", true],
    ["developer", false],
    ["analyst", false],
    ["support", false],
  ] as const)("%s: %s", (role, expected) => {
    expect(canRetryWebhook(role)).toBe(expected);
  });

  it("is decided for every role there is, so a new role is a decision and not an accident", () => {
    expect(ROLES.map((role) => [role, canRetryWebhook(role)])).toHaveLength(5);
  });
});

describe("isRetryable", () => {
  it("is only a failed event: the others are the worker's", () => {
    expect(
      ["received", "processed", "ignored", "failed", "", "FAILED"].filter(isRetryable),
    ).toEqual(["failed"]);
  });
});

describe("shortEventId", () => {
  it("keeps the first characters of the provider's id", () => {
    expect(shortEventId("evt_1Abcdefghij")).toBe("evt_1Abcde");
  });
});
