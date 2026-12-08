import { describe, expect, it } from "vitest";
import { merchantFailure } from "../lib/merchant-errors";

describe("what a refused creation of a merchant means", () => {
  it("sends a person who already has a merchant on to the dashboard", () => {
    expect(merchantFailure(409, "already_a_member")).toEqual({ kind: "already_a_member" });
  });

  it("sends a person who has not accepted the terms to the terms", () => {
    expect(merchantFailure(403, "terms_not_accepted")).toEqual({ kind: "terms" });
  });

  it.each([
    [400, "validation_error", "name"],
    [429, "rate_limited", "Wait a minute"],
    [0, "preview_unavailable", "preview"],
    [500, "internal_error", "Try again"],
    [0, "network", "Try again"],
  ])("says in its own words what %i %s means", (status, code, fragment) => {
    const failure = merchantFailure(status, code);

    expect(failure.kind).toBe("message");
    expect(failure.kind === "message" && failure.message).toContain(fragment);
  });

  it("never shows what the API wrote", () => {
    const failure = merchantFailure(409, "something_else");

    expect(failure.kind === "message" && failure.message).not.toContain("something_else");
  });
});
