import { describe, expect, it } from "vitest";
import { teamFailure } from "../lib/team-errors";

describe("teamFailure", () => {
  it("sends a missing or stale second factor to the code screen", () => {
    expect(teamFailure(403, "step_up_required")).toEqual({ kind: "step_up" });
  });

  it("says the demo merchant's team cannot be changed", () => {
    expect(teamFailure(403, "demo_read_only")).toEqual({
      kind: "message",
      message: expect.stringMatching(/demo/i),
    });
  });

  it("says plainly when the role does not allow it, whatever the reason behind", () => {
    expect(teamFailure(403, "forbidden")).toEqual({
      kind: "message",
      message: expect.stringMatching(/not allowed/i),
    });
  });

  it("says when the member is gone", () => {
    expect(teamFailure(404, "not_found")).toEqual({
      kind: "message",
      message: expect.stringMatching(/not found/i),
    });
  });

  it("tells a person who is being limited to wait", () => {
    expect(teamFailure(429, "rate_limited")).toEqual({
      kind: "message",
      message: expect.stringMatching(/wait/i),
    });
  });

  it("says the preview build cannot do it", () => {
    expect(teamFailure(0, "preview_unavailable")).toEqual({
      kind: "message",
      message: expect.stringMatching(/preview/i),
    });
  });

  it.each([
    [0, "network"],
    [500, "internal_error"],
    [502, "error"],
    [400, "validation_error"],
  ])(
    "gives one plain message for anything else (%s %s), never the API's own words",
    (status, code) => {
      const failure = teamFailure(status, code);

      expect(failure).toEqual({
        kind: "message",
        message: expect.stringMatching(/could not be completed/i),
      });
      expect(JSON.stringify(failure)).not.toContain(code);
    },
  );

  it("does not take a code for the step-up on another status", () => {
    expect(teamFailure(500, "step_up_required")).not.toEqual({ kind: "step_up" });
  });
});
