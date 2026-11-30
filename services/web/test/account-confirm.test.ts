import { describe, expect, it } from "vitest";
import { CONFIRM_WORD, confirmsDeletion } from "../lib/account-confirm";

describe("confirmsDeletion", () => {
  it.each([CONFIRM_WORD, CONFIRM_WORD.toUpperCase(), `  ${CONFIRM_WORD} `, "DeLeTe"])(
    "accepts %j",
    (typed) => {
      expect(confirmsDeletion(typed)).toBe(true);
    },
  );

  it.each(["", "del", "deletee", "delete my account", "remove", "de lete"])(
    "refuses %j",
    (typed) => {
      expect(confirmsDeletion(typed)).toBe(false);
    },
  );
});
