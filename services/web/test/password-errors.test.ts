import { describe, expect, it } from "vitest";
import { passwordUpdateFailure } from "../lib/password-errors";

describe("passwordUpdateFailure", () => {
  it("sends a session that is not at the second level to the code screen", () => {
    expect(passwordUpdateFailure({ status: 403, code: "insufficient_aal" })).toEqual({
      kind: "step_up",
    });
  });

  it("knows the same refusal when it comes as a 401 with only the provider's words", () => {
    // Older releases of the identity provider answered this with no code at all.
    const failure = passwordUpdateFailure({
      status: 401,
      message: "AAL2 session is required to update email or password when MFA is enabled.",
    });

    expect(failure).toEqual({ kind: "step_up" });
  });

  it.each([
    [{ status: 401 }],
    [{ status: 403, code: "session_not_found" }],
    [{ status: 403, code: "session_expired" }],
    [{ status: 401, code: "no_authorization" }],
    [{ status: 401, code: "bad_jwt" }],
    [{ status: 404, code: "user_not_found" }],
  ])("sends an expired or missing session back to the start: %j", (error) => {
    expect(passwordUpdateFailure(error)).toEqual({ kind: "session_lost" });
  });

  it("says what is wrong with a password that repeats the old one", () => {
    const failure = passwordUpdateFailure({ status: 422, code: "same_password" });

    expect(failure).toEqual({ kind: "message", message: expect.stringMatching(/not used before/) });
  });

  it("says what is wrong with a password that is too easy to guess", () => {
    const failure = passwordUpdateFailure({ status: 422, code: "weak_password" });

    expect(failure).toEqual({
      kind: "message",
      message: expect.stringMatching(/too easy to guess/),
    });
  });

  it("tells a person who is being limited to wait", () => {
    const failure = passwordUpdateFailure({ status: 429, code: "over_request_rate_limit" });

    expect(failure).toEqual({ kind: "message", message: expect.stringMatching(/Wait/) });
  });

  it("asks for a fresh sign-in when the provider wants one", () => {
    const failure = passwordUpdateFailure({ status: 400, code: "reauthentication_needed" });

    expect(failure).toEqual({ kind: "message", message: expect.stringMatching(/sign in again/i) });
  });

  it.each([
    [{ status: 400, name: "AuthSessionMissingError" }],
    [{ status: 400, name: "AuthSessionMissingError", message: "Auth session missing!" }],
  ])("starts again when the provider says there is no session: %j", (error) => {
    expect(passwordUpdateFailure(error)).toEqual({ kind: "session_lost" });
  });

  it("tells a person who is being limited to wait, with no code to go by", () => {
    expect(passwordUpdateFailure({ status: 429 })).toEqual({
      kind: "message",
      message: expect.stringMatching(/Wait/),
    });
  });

  it("asks for a fresh sign-in when the provider cannot use the proof of one either", () => {
    expect(passwordUpdateFailure({ status: 400, code: "reauthentication_not_valid" })).toEqual({
      kind: "message",
      message: expect.stringMatching(/sign in again/i),
    });
  });

  it("gives one plain message for anything else, and never the provider's own words", () => {
    const failure = passwordUpdateFailure({ status: 500, code: "unexpected_failure" });

    expect(failure).toEqual({ kind: "message", message: expect.stringMatching(/Try again later/) });
    expect(JSON.stringify(failure)).not.toMatch(/unexpected_failure/);
  });
});
