import { describe, expect, it } from "vitest";
import { reviewMessage } from "../lib/review-errors";

describe("reviewMessage", () => {
  it("says someone acknowledged it already, which is the usual answer to a stale page", () => {
    expect(reviewMessage(409, "already_acknowledged")).toMatch(/already/i);
  });

  it("says the finding was not found", () => {
    expect(reviewMessage(404, "not_found")).toMatch(/not found/i);
  });

  it("says plainly when the role does not allow it", () => {
    expect(reviewMessage(403, "forbidden")).toMatch(/not allowed/i);
  });

  it("says what a note may be when the API refuses it", () => {
    expect(reviewMessage(400, "validation_error")).toMatch(/note/i);
  });

  it("tells a person who is being limited to wait", () => {
    expect(reviewMessage(429, "rate_limited")).toMatch(/wait/i);
  });

  it("says the preview build cannot do it", () => {
    expect(reviewMessage(0, "preview_unavailable")).toMatch(/preview/i);
  });

  it.each([
    [0, "network"],
    [500, "internal_error"],
    [502, "error"],
  ])(
    "gives one plain message for anything else (%s %s), never the API's own words",
    (status, code) => {
      const message = reviewMessage(status, code);

      expect(message).toMatch(/could not be completed/i);
      expect(message).not.toContain(code);
    },
  );
});
