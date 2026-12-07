import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { ConfigError, getSiteUrl } from "../lib/env";

describe("getSiteUrl", () => {
  it("returns the address with no trailing slash", () => {
    expect(getSiteUrl({ SITE_URL: "http://localhost:3000/" })).toBe("http://localhost:3000");
  });

  it("allows plain http on the laptop", () => {
    expect(getSiteUrl({ SITE_URL: "http://localhost:3000" })).toBe("http://localhost:3000");
  });

  it("is refused when it is not set, so no link is ever built from a request", () => {
    expect(() => getSiteUrl({})).toThrow(ConfigError);
    expect(() => getSiteUrl({ SITE_URL: "" })).toThrow(ConfigError);
  });

  it.each([
    ["a path", "https://acme.example/app"],
    ["a query", "https://acme.example/?next=/x"],
    ["a fragment", "https://acme.example/#x"],
    ["credentials", "https://user:pass@acme.example"],
    ["another scheme", "ftp://acme.example"],
    ["not an address", "acme.example"],
  ])("is refused with %s", (_label, value) => {
    expect(() => getSiteUrl({ SITE_URL: value })).toThrow(ConfigError);
  });

  it("must use TLS in the cloud, however the cloud is recognised", () => {
    expect(() => getSiteUrl({ RUNTIME: "cloud", SITE_URL: "http://acme.example" })).toThrow(
      /https/,
    );
    expect(() => getSiteUrl({ K_SERVICE: "web", SITE_URL: "http://acme.example" })).toThrow(
      /https/,
    );
    expect(getSiteUrl({ RUNTIME: "cloud", SITE_URL: "https://acme.example" })).toBe(
      "https://acme.example",
    );
  });
});
