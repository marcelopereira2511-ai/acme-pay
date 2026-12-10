import { describe, expect, it } from "vitest";
import { askMessage, cellText, MAX_QUESTION_LENGTH, questionProblem } from "../lib/ask-rules";

describe("what is wrong with a question, before the model is asked", () => {
  it.each([
    "How many payments failed yesterday?",
    "  a  ",
    "x".repeat(MAX_QUESTION_LENGTH),
    "€".repeat(500),
  ])("accepts %j", (text) => {
    expect(questionProblem(text)).toBeUndefined();
  });

  it.each([
    ["nothing", ""],
    ["spaces", "   "],
    ["more than 500 characters", "x".repeat(MAX_QUESTION_LENGTH + 1)],
    ["a line break", "one\ntwo"],
    ["a hidden character", "one\u200Btwo"],
    ["a NUL", "one\u0000two"],
  ])("refuses %s, with a sentence", (_label, text) => {
    expect(questionProblem(text)).toMatch(/1 to 500 characters/);
  });
});

describe("what a refused question means for the person", () => {
  it.each([
    [503, "support_unavailable", /not available in this environment/i],
    [503, "reports_unavailable", /not available in this environment/i],
    [502, "support_failed", /failed to answer/i],
    [429, "question_in_progress", /still being answered/i],
    [429, "ai_daily_limit", /today's questions|tomorrow|used all/i],
    [503, "ai_budget_unavailable", /paused|counter/i],
    [429, "rate_limited", /too many questions/i],
    [422, "query_not_allowed", /not allowed to run/i],
    [422, "query_too_slow", /too long/i],
    [422, "query_failed", /could not run/i],
    [400, "validation_error", /1 to 500 characters/],
    [0, "preview_unavailable", /preview/i],
    [0, "network", /may still be working/i],
    [0, "unreadable", /try again/i],
    [500, "internal", /try again/i],
  ])("%i %s", (status, code, pattern) => {
    expect(askMessage(status, code)).toMatch(pattern);
  });

  it("never repeats what the API wrote", () => {
    expect(askMessage(422, "<script>alert(1)</script>")).not.toContain("script");
  });
});

describe("a cell of a report as text", () => {
  it.each([
    [null, "—"],
    [undefined, "—"],
    ["a", "a"],
    [42, "42"],
    [true, "true"],
    [{ a: 1 }, '{"a":1}'],
    [[1, 2], "[1,2]"],
  ])("%j is %j", (value, text) => {
    expect(cellText(value)).toBe(text);
  });

  it("is cut short, and what is cut is not shown", () => {
    const shown = cellText("x".repeat(500));

    expect(shown.length).toBeLessThan(250);
    expect(shown.endsWith("…")).toBe(true);
  });

  it("keeps markup as text", () => {
    expect(cellText("<img src=x onerror=alert(1)>")).toBe("<img src=x onerror=alert(1)>");
  });
});
