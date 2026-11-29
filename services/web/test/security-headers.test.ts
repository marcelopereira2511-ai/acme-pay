import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// lib/env is server-only; the proxy reads it to decide whether Supabase is set up.
vi.mock("server-only", () => ({}));

// A Supabase client that refreshes the session by setting one cookie, the way
// the real one does when the access token has expired.
const refresh = vi.hoisted(() => ({
  cookies: [] as { name: string; value: string; options: Record<string, unknown> }[],
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    options: { cookies: { setAll: (cookies: typeof refresh.cookies) => void } },
  ) => ({
    auth: {
      getUser: async () => {
        options.cookies.setAll(refresh.cookies);
        return { data: { user: null }, error: null };
      },
    },
  }),
}));

import nextConfig from "../next.config";
import { proxy, config as proxyConfig } from "../proxy";

const REQUEST_HEADER_PREFIX = "x-middleware-request-";

function request(headers: Record<string, string> = {}): NextRequest {
  return new NextRequest("http://localhost:3000/payments", { headers });
}

function nonceIn(policy: string | null): string | undefined {
  return policy?.match(/'nonce-([^']+)'/)?.[1];
}

afterEach(() => {
  vi.unstubAllEnvs();
  refresh.cookies = [];
});

describe("proxy: the Content-Security-Policy of every page", () => {
  it("sets the policy on the response", async () => {
    const response = await proxy(request());

    const policy = response.headers.get("content-security-policy");
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
  });

  it("hands the page the same policy, and so the same nonce, that it sends the browser", async () => {
    const response = await proxy(request());

    const sent = response.headers.get("content-security-policy");
    const forwarded = response.headers.get(`${REQUEST_HEADER_PREFIX}content-security-policy`);
    expect(nonceIn(sent)).toBeDefined();
    expect(forwarded).toBe(sent);
  });

  it("uses a fresh nonce for every request", async () => {
    const first = await proxy(request());
    const second = await proxy(request());

    expect(nonceIn(first.headers.get("content-security-policy"))).not.toBe(
      nonceIn(second.headers.get("content-security-policy")),
    );
  });

  it("ignores a policy sent by the client", async () => {
    const response = await proxy(
      request({ "content-security-policy": "script-src 'unsafe-inline' https://attacker.example" }),
    );

    const policy = response.headers.get("content-security-policy") ?? "";
    const forwarded = response.headers.get(`${REQUEST_HEADER_PREFIX}content-security-policy`) ?? "";
    expect(policy).not.toContain("attacker");
    expect(policy.match(/script-src [^;]*/)?.[0]).not.toContain("unsafe-inline");
    expect(forwarded).not.toContain("attacker");
  });

  describe("when Supabase refreshes the session", () => {
    function withSupabase(): void {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
      refresh.cookies = [{ name: "sb-test-auth-token", value: "refreshed", options: {} }];
    }

    it("still carries the policy, on the response and on the request the page sees", async () => {
      withSupabase();

      const response = await proxy(request({ cookie: "sb-test-auth-token=stale; other=1" }));

      const sent = response.headers.get("content-security-policy");
      expect(nonceIn(sent)).toBeDefined();
      expect(response.headers.get(`${REQUEST_HEADER_PREFIX}content-security-policy`)).toBe(sent);
    });

    it("hands the page the refreshed cookie, so it renders as the refreshed user", async () => {
      withSupabase();

      const response = await proxy(request({ cookie: "sb-test-auth-token=stale; other=1" }));

      const seenByPage = response.headers.get(`${REQUEST_HEADER_PREFIX}cookie`) ?? "";
      expect(seenByPage).toContain("sb-test-auth-token=refreshed");
      expect(seenByPage).toContain("other=1");
      expect(seenByPage).not.toContain("stale");
    });

    it("sends the refreshed cookie to the browser as httpOnly", async () => {
      withSupabase();

      const response = await proxy(request({ cookie: "sb-test-auth-token=stale" }));

      const setCookie = response.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain("sb-test-auth-token=refreshed");
      expect(setCookie.toLowerCase()).toContain("httponly");
    });
  });
});

describe("proxy: which paths it covers", () => {
  // The matcher is a path pattern whose body is a regular expression.
  const covered = new RegExp(`^${proxyConfig.matcher[0]}$`);

  it.each([
    "/payments",
    "/payments/0b6d0f0e-8b0a-4c5e-9a53-1c2f4d5e6a7b",
    "/login",
    "/step-up",
    "/",
  ])("covers the page %j", (path) => {
    expect(covered.test(path)).toBe(true);
  });

  it.each(["/_next/static/chunks/app.js", "/_next/image", "/favicon.ico", "/healthz"])(
    "leaves %j alone: nothing to protect and nothing to refresh",
    (path) => {
      expect(covered.test(path)).toBe(false);
    },
  );

  it.each([
    "/healthzx",
    "/healthz/extra",
    "/_next/staticfoo",
    "/_next/imagefoo",
    "/favicon.icoX",
    "/faviconXico",
  ])("does not let %j slip past on a look-alike prefix", (path) => {
    expect(covered.test(path)).toBe(true);
  });
});

describe("next.config: headers every response carries", () => {
  async function configured(): Promise<Record<string, string>> {
    const rules = (await nextConfig.headers?.()) ?? [];
    const everything = rules.filter((rule) => rule.source === "/:path*");
    return Object.fromEntries(
      everything.flatMap((rule) => rule.headers).map((h) => [h.key.toLowerCase(), h.value]),
    );
  }

  it("applies to every path", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];

    expect(rules.some((rule) => rule.source === "/:path*")).toBe(true);
  });

  it("forbids sniffing, framing and leaking the address a page was opened at", async () => {
    const headers = await configured();

    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["referrer-policy"]).toBe("no-referrer");
  });

  it("isolates the window and refuses device features a dashboard never uses", async () => {
    const headers = await configured();

    expect(headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(headers["permissions-policy"]).toBe(
      "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    );
  });

  it("asks browsers to keep using https once they have", async () => {
    const headers = await configured();

    expect(headers["strict-transport-security"]).toBe("max-age=31536000");
  });
});
