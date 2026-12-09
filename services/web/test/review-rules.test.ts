import { describe, expect, it } from "vitest";
import {
  canAcknowledgeReview,
  canSeeReviews,
  MAX_NOTE_LENGTH,
  noteProblem,
} from "../lib/review-rules";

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

describe("noteProblem", () => {
  it("accepts a note a person can read, and says nothing", () => {
    expect(noteProblem("Refunded at the provider by hand.")).toBeUndefined();
    expect(noteProblem("x".repeat(MAX_NOTE_LENGTH))).toBeUndefined();
    // The API trims first, so spaces around a note of 500 characters are not part of its length.
    expect(noteProblem(`  ${"x".repeat(MAX_NOTE_LENGTH)}  `)).toBeUndefined();
  });

  it.each([
    ["nothing", ""],
    ["spaces", "    "],
    ["more than 500 characters", "x".repeat(MAX_NOTE_LENGTH + 1)],
    ["a line break", "one\ntwo"],
    ["a hidden character", "one\u200Btwo"],
    ["an invisible character only", "\u2800"],
    ["punctuation only", "...!"],
  ])("refuses a note of %s", (_label, text) => {
    expect(noteProblem(text)).toMatch(/note/i);
  });
});
