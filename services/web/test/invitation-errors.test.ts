import { describe, expect, it } from "vitest";
import { invitationFailure } from "../lib/invitation-errors";

describe("what a refused invitation action means", () => {
  it("sends a person who needs a recent code to enter one", () => {
    expect(invitationFailure(403, "step_up_required")).toEqual({ kind: "step_up" });
  });

  it("sends a person who has not accepted the terms to the terms", () => {
    expect(invitationFailure(403, "terms_not_accepted")).toEqual({ kind: "terms" });
  });

  it("tells a person who is a member already apart, so the one answering can be sent on", () => {
    expect(invitationFailure(409, "already_a_member")).toEqual({ kind: "already_a_member" });
  });

  it.each([
    [503, "invitations_unavailable", "not enabled"],
    [409, "already_registered", "already has an account"],
    [409, "already_invited", "invited already"],
    [429, "invitation_limit", "tomorrow"],
    [429, "rate_limited", "Wait a minute"],
    [502, "identity_provider_unavailable", "could not be sent"],
    [410, "invitation_closed", "no longer open"],
    [404, "not_found", "not found"],
    [403, "demo_read_only", "demo"],
    [403, "forbidden", "not allowed"],
    [400, "validation_error", "address"],
    [0, "preview_unavailable", "preview"],
    [500, "internal_error", "Try again"],
    [0, "network", "Try again"],
  ])("says in its own words what %i %s means", (status, code, fragment) => {
    const failure = invitationFailure(status, code);

    expect(failure.kind).toBe("message");
    expect(failure.kind === "message" && failure.message).toContain(fragment);
  });

  it("never shows what the API wrote", () => {
    const failure = invitationFailure(409, "some_new_code");

    expect(failure.kind === "message" && failure.message).not.toContain("some_new_code");
  });
});
