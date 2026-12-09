import { randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
  RECOVERY_CODE_COUNT,
} from "../src/auth/recovery-codes.ts";

const SHAPE = /^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/;

describe("recovery codes", () => {
  test("makes ten codes of four groups of four, in an alphabet with nothing to mistake", () => {
    const codes = generateRecoveryCodes();

    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(RECOVERY_CODE_COUNT).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(SHAPE);
    }
  });

  test("never makes the same code twice in a set, nor the same set twice", () => {
    const first = generateRecoveryCodes();
    const second = generateRecoveryCodes();

    expect(new Set(first).size).toBe(first.length);
    expect(second).not.toEqual(first);
  });

  describe("reading what a person typed", () => {
    const code = "ABCD-EFGH-JKLM-NPQR";

    test.each([
      ["as shown", code],
      ["in lower case", code.toLowerCase()],
      ["without the hyphens", "ABCDEFGHJKLMNPQR"],
      ["with spaces around and inside", "  abcd efgh  jklm-npqr "],
    ])("accepts the code %s", (_label, typed) => {
      expect(normalizeRecoveryCode(typed)).toBe("ABCDEFGHJKLMNPQR");
    });

    test.each([
      ["too short", "ABCD-EFGH-JKLM"],
      ["too long", "ABCD-EFGH-JKLM-NPQRS"],
      ["with a letter that is not in the alphabet", "ABCD-EFGH-JKLM-NPQ0"],
      ["with a full-width letter", "ＡＢＣＤ-EFGH-JKLM-NPQR"],
      ["empty", ""],
      ["with a line break inside", "ABCD-EFGH\nJKLM-NPQR"],
    ])("refuses a code %s", (_label, typed) => {
      expect(normalizeRecoveryCode(typed)).toBeUndefined();
    });
  });

  describe("what is kept", () => {
    const user = randomUUID();
    const code = "ABCDEFGHJKLMNPQR";

    test("is a hash of 64 hex characters that does not contain the code", () => {
      const hash = hashRecoveryCode(user, code);

      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      expect(hash.toLowerCase()).not.toContain(code.toLowerCase());
    });

    test("is the same for the same person and code, and differs for another person or code", () => {
      expect(hashRecoveryCode(user, code)).toBe(hashRecoveryCode(user, code));
      expect(hashRecoveryCode(randomUUID(), code)).not.toBe(hashRecoveryCode(user, code));
      expect(hashRecoveryCode(user, "ABCDEFGHJKLMNPQS")).not.toBe(hashRecoveryCode(user, code));
    });
  });
});
