import { describe, expect, it } from "vitest";
import { endpointMessage } from "../lib/webhook-endpoint-errors";

describe("what a refused change of an endpoint means for the person", () => {
  it.each([
    [422, "invalid_endpoint_url", /cannot be used/i],
    [409, "endpoint_limit", /five/i],
    [409, "too_many_pending", /waiting/i],
    [503, "endpoint_busy", /try again/i],
    [403, "demo_read_only", /demo/i],
    [403, "forbidden", /not allowed/i],
    [404, "not_found", /not found/i],
    [400, "validation_error", /not valid/i],
    [429, "rate_limited", /too many/i],
    [0, "preview_unavailable", /preview/i],
    [0, "unreadable", /may have been made/i],
    [0, "network", /may have been made/i],
    [0, "other", /try again/i],
    [500, "internal", /try again/i],
  ])("%i %s", (status, code, pattern) => {
    expect(endpointMessage(status, code)).toMatch(pattern);
  });

  it("never repeats what the API wrote, nor an address", () => {
    expect(endpointMessage(422, "https://secret.example.com/path")).not.toContain("secret.example");
  });
});
