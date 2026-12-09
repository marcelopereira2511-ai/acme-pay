import { describe, expect, it } from "vitest";
import { canAcknowledgeReview, canSeeReviews, MAX_NOTE_LENGTH } from "../lib/review-rules";

describe("canSeeReviews", () => {
  it.each([
    ["owner", true],
    ["admin", true],
    ["analyst", true],
    ["developer", false],
    ["support", false],
  ] as const)("%s: %s", (role, expected) => {
    expect(canSeeReviews(role)).toBe(expected);
  });
});

describe("canAcknowledgeReview", () => {
  it.each([
    ["owner", true],
    ["admin", true],
    ["analyst", false],
    ["developer", false],
    ["support", false],
  ] as const)("%s: %s", (role, expected) => {
    expect(canAcknowledgeReview(role)).toBe(expected);
  });
});

it("a note is at most as long as the API takes", () => {
  expect(MAX_NOTE_LENGTH).toBe(500);
});
