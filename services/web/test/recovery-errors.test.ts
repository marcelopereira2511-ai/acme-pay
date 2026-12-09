import { describe, expect, it } from "vitest";
import { recoveryFailure } from "../lib/recovery-errors";

function messageOf(status: number, code: string): string {
  const failure = recoveryFailure(status, code);
  if (failure.kind !== "message") {
    throw new Error(`expected a message, got ${failure.kind}`);
  }
  return failure.message;
}

describe("recoveryFailure", () => {
  it("sends a missing or stale second factor to the code screen, with no message", () => {
    expect(recoveryFailure(403, "step_up_required")).toEqual({ kind: "step_up" });
  });

  it("says a code that did not work, and that each works once", () => {
    expect(messageOf(403, "recovery_code_invalid")).toMatch(/did not work/);
    expect(messageOf(403, "recovery_code_invalid")).toMatch(/once/);
  });

  it("says the password was not confirmed just now", () => {
    expect(messageOf(403, "password_required")).toMatch(/password/i);
  });

  it("says when this deployment cannot do it, and where else to go", () => {
    const message = messageOf(503, "recovery_unavailable");

    expect(message).toMatch(/not enabled|not available/i);
    expect(message).toMatch(/Supabase/);
  });

  it("says the code was not used when the provider failed", () => {
    expect(messageOf(502, "identity_provider_unavailable")).toMatch(/was not used/);
  });

  it("says to wait when asked too often", () => {
    expect(messageOf(429, "rate_limited")).toMatch(/wait/i);
  });

  it("says to check the code on a bad request", () => {
    expect(messageOf(400, "validation_error")).toMatch(/code/);
  });

  it("explains a preview build and falls back to a general sentence", () => {
    expect(messageOf(0, "preview_unavailable")).toMatch(/preview/);
    expect(messageOf(500, "whatever")).toMatch(/could not be completed/);
    expect(messageOf(404, "x")).toMatch(/could not be completed/);
  });

  it("says it is not known whether it worked when the answer was lost, and what to do about the codes", () => {
    for (const code of ["network", "unreadable"]) {
      const message = messageOf(0, code);

      expect(message).toMatch(/not known whether/);
      expect(message).toMatch(/new set/);
    }
  });

  it("never shows what the API said: only the status and the code are read", () => {
    const failure = recoveryFailure(403, "recovery_code_invalid <script>alert(1)</script>");

    expect(JSON.stringify(failure)).not.toContain("script");
  });
});
