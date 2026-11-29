import { describe, expect, it } from "vitest";
import { safeNextPath, stepUpUrl } from "../lib/redirect";

describe("safeNextPath", () => {
  it.each([
    "/payments",
    "/payments/0b6d0f0e-8b0a-4c5e-9a53-1c2f4d5e6a7b",
    "/payments?cursor=abc",
    "/inbox",
  ])("keeps the path %j on this site", (path) => {
    expect(safeNextPath(path)).toBe(path);
  });

  it.each([
    "//evil.example",
    "//evil.example/payments",
    "/\\evil.example",
    "\\\\evil.example",
    "https://evil.example",
    "http://evil.example/payments",
    "javascript:alert(1)",
    "data:text/html,x",
    "payments",
    "",
    " /payments",
    "/payments\n/evil",
    "/payments\r\nSet-Cookie: x=1",
    "/pay ments",
    "/payments#frag",
    "/step-up",
    "/step-up?next=/payments",
  ])("falls back for %j", (path) => {
    expect(safeNextPath(path)).toBe("/payments");
  });

  it("falls back when the value is missing or not a single string", () => {
    expect(safeNextPath(undefined)).toBe("/payments");
    expect(safeNextPath(["/payments", "/inbox"])).toBe("/payments");
    expect(safeNextPath(null)).toBe("/payments");
  });

  it("uses the fallback it is given", () => {
    expect(safeNextPath("//evil.example", "/inbox")).toBe("/inbox");
  });
});

describe("stepUpUrl", () => {
  it("sends the person to the code screen and back to where they were", () => {
    expect(stepUpUrl("/payments/abc")).toBe("/step-up?next=%2Fpayments%2Fabc");
  });

  it("never carries an unsafe destination", () => {
    expect(stepUpUrl("//evil.example")).toBe("/step-up?next=%2Fpayments");
  });
});
