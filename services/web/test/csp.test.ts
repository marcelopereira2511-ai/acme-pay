import { describe, expect, it } from "vitest";
import { buildContentSecurityPolicy, createNonce } from "../lib/csp";

const NONCE = "dGVzdC1ub25jZS0wMTIzNDU2Nzg5";

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [name = "", ...values] = part.split(/\s+/);
        return [name, values] as const;
      }),
  );
}

describe("createNonce", () => {
  it("is long enough to be unguessable and safe inside a header", () => {
    const nonce = createNonce();

    expect(nonce.length).toBeGreaterThanOrEqual(22);
    expect(nonce).toMatch(/^[A-Za-z0-9+/=_-]+$/);
  });

  it("is different every time", () => {
    const nonces = new Set(Array.from({ length: 50 }, () => createNonce()));

    expect(nonces.size).toBe(50);
  });
});

describe("buildContentSecurityPolicy", () => {
  const production = directives(buildContentSecurityPolicy({ nonce: NONCE, development: false }));

  it("runs scripts only from this origin or carrying the request's nonce", () => {
    expect(production.get("script-src")).toEqual([
      "'self'",
      `'nonce-${NONCE}'`,
      "'strict-dynamic'",
    ]);
  });

  it("never allows inline script or eval in production", () => {
    const policy = buildContentSecurityPolicy({ nonce: NONCE, development: false });

    expect(policy).not.toContain("'unsafe-eval'");
    expect(production.get("script-src")).not.toContain("'unsafe-inline'");
  });

  it("allows eval in development only, where React needs it for stack traces", () => {
    const development = directives(buildContentSecurityPolicy({ nonce: NONCE, development: true }));

    expect(development.get("script-src")).toContain("'unsafe-eval'");
  });

  it("keeps style elements strict and allows only style attributes inline", () => {
    expect(production.get("style-src")).toEqual(["'self'", `'nonce-${NONCE}'`]);
    expect(production.get("style-src-attr")).toEqual(["'unsafe-inline'"]);
  });

  it("closes the doors a dashboard never uses", () => {
    expect(production.get("default-src")).toEqual(["'self'"]);
    expect(production.get("object-src")).toEqual(["'none'"]);
    expect(production.get("base-uri")).toEqual(["'self'"]);
    expect(production.get("form-action")).toEqual(["'self'"]);
    expect(production.get("frame-ancestors")).toEqual(["'none'"]);
    expect(production.get("connect-src")).toEqual(["'self'"]);
  });

  it("names workers on their own, because strict-dynamic makes browsers ignore self for scripts", () => {
    expect(production.get("worker-src")).toEqual(["'self'"]);
  });

  it("loads images and fonts from this origin, plus inline data images", () => {
    expect(production.get("img-src")).toEqual(["'self'", "data:"]);
    expect(production.get("font-src")).toEqual(["'self'"]);
  });

  it("carries a different nonce for a different request", () => {
    const other = buildContentSecurityPolicy({
      nonce: "b3RoZXItbm9uY2UtOTg3NjU0MzIx",
      development: false,
    });

    expect(other).not.toBe(buildContentSecurityPolicy({ nonce: NONCE, development: false }));
  });

  it.each([
    "",
    "short",
    "has space in it 0123456789",
    "quote'inside0123456789",
    "semi;colon0123456789",
  ])("refuses a nonce that could break out of the header: %j", (nonce) => {
    expect(() => buildContentSecurityPolicy({ nonce, development: false })).toThrow();
  });
});
