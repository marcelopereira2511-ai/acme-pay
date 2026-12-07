import { describe, expect, it } from "vitest";
import { PASSWORD_MAX_BYTES, PASSWORD_MIN_LENGTH, passwordProblem } from "../lib/password-policy";

const GOOD = "correct horse battery";

describe("passwordProblem", () => {
  it("accepts a long enough password that was typed twice the same", () => {
    expect(passwordProblem(GOOD, GOOD)).toBeUndefined();
  });

  it("refuses one shorter than the minimum, whatever the confirmation says", () => {
    const short = "a".repeat(PASSWORD_MIN_LENGTH - 1);

    expect(passwordProblem(short, short)).toMatch(/at least 12 characters/);
  });

  it("accepts exactly the minimum length", () => {
    const exact = "a".repeat(PASSWORD_MIN_LENGTH);

    expect(passwordProblem(exact, exact)).toBeUndefined();
  });

  it("counts bytes against the longest the identity provider keeps", () => {
    // 37 two-byte characters are 37 characters long and 74 bytes: the provider's
    // hash would only ever read the first 72 of them.
    const wide = "é".repeat(37);
    expect(wide.length).toBeLessThan(PASSWORD_MAX_BYTES);

    expect(passwordProblem(wide, wide)).toMatch(/too long/);
  });

  it("accepts a password of exactly the longest size", () => {
    const longest = "a".repeat(PASSWORD_MAX_BYTES);

    expect(passwordProblem(longest, longest)).toBeUndefined();
  });

  it("refuses two different entries", () => {
    expect(passwordProblem(GOOD, `${GOOD}!`)).toMatch(/do not match/);
  });

  it("names the length first when both are wrong", () => {
    expect(passwordProblem("short", "different")).toMatch(/at least 12 characters/);
  });
});
