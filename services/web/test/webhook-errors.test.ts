import { describe, expect, it } from "vitest";
import { webhookRetryMessage } from "../lib/webhook-errors";

describe("webhookRetryMessage", () => {
  it("says the event is not failed any more, which is the usual answer to a stale page", () => {
    expect(webhookRetryMessage(409, "not_failed")).toMatch(/no longer failed|not failed/i);
  });

  it("says the event was not found", () => {
    expect(webhookRetryMessage(404, "not_found")).toMatch(/not found/i);
  });

  it("says plainly when the role does not allow it", () => {
    expect(webhookRetryMessage(403, "forbidden")).toMatch(/not allowed/i);
  });

  it("tells a person who is being limited to wait", () => {
    expect(webhookRetryMessage(429, "rate_limited")).toMatch(/wait/i);
  });

  it("says the preview build cannot do it", () => {
    expect(webhookRetryMessage(0, "preview_unavailable")).toMatch(/preview/i);
  });

  it.each([
    [0, "network"],
    [500, "internal_error"],
    [502, "error"],
    [400, "validation_error"],
  ])(
    "gives one plain message for anything else (%s %s), never the API's own words",
    (status, code) => {
      const message = webhookRetryMessage(status, code);

      expect(message).toMatch(/could not be completed/i);
      expect(message).not.toContain(code);
    },
  );
});
