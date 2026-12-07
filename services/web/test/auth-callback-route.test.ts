import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const link = vi.hoisted(() => ({ completeEmailLink: vi.fn() }));
vi.mock("../lib/email-link", () => link);

import { GET, HEAD } from "../app/auth/callback/route";

// The address the server was started on, which in a container is 0.0.0.0: a
// redirect built from it would send the person there.
const SERVER_ADDRESS = "http://0.0.0.0:3000/auth/callback";

function request(query = ""): Request {
  return new Request(`${SERVER_ADDRESS}${query}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  link.completeEmailLink.mockResolvedValue({ kind: "ok", destination: "/reset-password" });
});

describe("GET /auth/callback", () => {
  it("hands the link's own values to the check", async () => {
    await GET(request("?token_hash=abc&type=recovery&code=xyz"));

    const [params] = link.completeEmailLink.mock.calls[0] as [URLSearchParams];
    expect(params.get("token_hash")).toBe("abc");
    expect(params.get("type")).toBe("recovery");
    expect(params.get("code")).toBe("xyz");
  });

  it("goes on to the page the check chose, with a relative address that nothing keeps", async () => {
    const response = await GET(request("?token_hash=abc&type=recovery"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("/reset-password");
    expect(response.headers.get("location")).not.toContain("0.0.0.0");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("sends an invalid link to ask for a new one", async () => {
    link.completeEmailLink.mockResolvedValue({ kind: "invalid" });

    const response = await GET(request("?token_hash=abc&type=recovery"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("/forgot-password?link=invalid");
  });

  it("does not follow an address named in the link", async () => {
    const response = await GET(
      request("?token_hash=abc&type=recovery&next=https%3A%2F%2Fevil.example%2F"),
    );

    expect(response.headers.get("location")).toBe("/reset-password");
  });

  it("does not run the check for a HEAD, which a link checker may send before the person clicks", async () => {
    const response = HEAD();

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
    expect(link.completeEmailLink).not.toHaveBeenCalled();
  });

  it("is never prerendered or shared between people", async () => {
    const route = await import("../app/auth/callback/route");

    expect(route.dynamic).toBe("force-dynamic");
  });
});
