import { describe, expect, it } from "vitest";
import {
  addressProblem,
  canManageEndpoints,
  deliveryTone,
  failureText,
  hostOf,
  MAX_ENDPOINTS,
} from "../lib/webhook-endpoint-rules";

describe("who is offered the webhook endpoints", () => {
  it.each(["owner", "admin"] as const)("%s is", (role) => {
    expect(canManageEndpoints(role)).toBe(true);
  });

  it.each(["developer", "analyst", "support"] as const)("%s is not", (role) => {
    expect(canManageEndpoints(role)).toBe(false);
  });

  it("a merchant has five at most, as the API says", () => {
    expect(MAX_ENDPOINTS).toBe(5);
  });
});

describe("what is wrong with an address, before the API is asked", () => {
  it.each([
    "https://hooks.example.com/in",
    "  https://hooks.example.com/in  ",
    "http://127.0.0.1:3100/hook",
  ])("accepts %j", (text) => {
    expect(addressProblem(text)).toBeUndefined();
  });

  it.each([
    ["nothing", ""],
    ["spaces", "   "],
    ["a space inside", "https://hooks.example.com/a b"],
    ["a line break", "https://hooks.example.com/a\nb"],
    ["a hidden character", "https://hooks.example.com/a\u200Bb"],
    ["a word that is not an address", "hooks"],
    ["another scheme", "ftp://hooks.example.com/in"],
    ["more than 2,048 characters", `https://hooks.example.com/${"a".repeat(2048)}`],
  ])("refuses %s, with a sentence", (_label, text) => {
    expect(addressProblem(text)).toMatch(/address/i);
  });
});

describe("the words for a delivery that failed", () => {
  it.each([
    ["unreachable", /reach/i],
    ["timeout", /time/i],
    ["http_status", /error/i],
    ["redirect", /redirect/i],
    ["refused_address", /refused/i],
    ["disabled", /off/i],
    ["internal", /internal/i],
  ])("says %s in words", (word, pattern) => {
    expect(failureText(word)).toMatch(pattern);
  });

  it("shows a word it does not know as a plain dash, never what it was", () => {
    expect(failureText("<script>")).toBe("Failed");
    expect(failureText(null)).toBe("—");
  });
});

describe("the host of an address", () => {
  it("is the host and not the path, which may be a secret", () => {
    expect(hostOf("https://hooks.example.com:8443/in/token-123?x=1")).toBe(
      "hooks.example.com:8443",
    );
  });

  it("is the text itself for something that is not an address", () => {
    expect(hostOf("not an address")).toBe("not an address");
  });
});

describe("the tone of a delivery's status", () => {
  it("is green for delivered, amber for waiting and red for failed, and grey for anything else", () => {
    expect(deliveryTone("delivered")).toBe("positive");
    expect(deliveryTone("pending")).toBe("pending");
    expect(deliveryTone("failed")).toBe("danger");
    expect(deliveryTone("whatever")).toBe("neutral");
  });
});
