import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const auth = vi.hoisted(() => ({
  verifyOtp: vi.fn(),
  exchangeCodeForSession: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock("../lib/supabase/server", () => ({ createClient: async () => ({ auth }) }));

import { completeEmailLink } from "../lib/email-link";

const HASH = "pkce_0123456789abcdef0123456789abcdef";

function params(query: Record<string, string>): URLSearchParams {
  return new URLSearchParams(query);
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.verifyOtp.mockResolvedValue({ data: {}, error: null });
  // What the provider's library returns for a code that was asked for as a recovery.
  auth.exchangeCodeForSession.mockResolvedValue({
    data: { session: {}, user: {}, redirectType: "recovery" },
    error: null,
  });
  auth.signOut.mockResolvedValue({ error: null });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("completeEmailLink", () => {
  it("turns the token in a recovery link into a session, and goes to the new-password page", async () => {
    const outcome = await completeEmailLink(params({ token_hash: HASH, type: "recovery" }));

    expect(outcome).toEqual({ kind: "ok", destination: "/reset-password" });
    expect(auth.verifyOtp).toHaveBeenCalledWith({ type: "recovery", token_hash: HASH });
  });

  it("turns the token in an invitation link into a session, and goes to the page that sets a password", async () => {
    const outcome = await completeEmailLink(params({ token_hash: HASH, type: "invite" }));

    expect(outcome).toEqual({ kind: "ok", destination: "/welcome" });
    expect(auth.verifyOtp).toHaveBeenCalledWith({ type: "invite", token_hash: HASH });
  });

  it.each(["signup", "magiclink", "email", "email_change", "recovery ", "INVITE", ""])(
    "does not sign anyone in from a token of type %j",
    async (type) => {
      expect(await completeEmailLink(params({ token_hash: HASH, type }))).toEqual({
        kind: "invalid",
      });
      expect(auth.verifyOtp).not.toHaveBeenCalled();
    },
  );

  it("does not take the destination from the link, whatever type it says", async () => {
    const outcome = await completeEmailLink(
      params({ token_hash: HASH, type: "invite", next: "https://evil.example", redirect_to: "/x" }),
    );

    expect(outcome).toEqual({ kind: "ok", destination: "/welcome" });
  });

  it("exchanges the code of a link that came back through the provider", async () => {
    const outcome = await completeEmailLink(params({ code: HASH }));

    expect(outcome).toEqual({ kind: "ok", destination: "/reset-password" });
    expect(auth.exchangeCodeForSession).toHaveBeenCalledWith(HASH);
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it.each([
    ["a code asked for as something else", { redirectType: null }],
    ["a code of another kind of link", { redirectType: "signup" }],
    ["an answer that does not say", {}],
  ])("does not sign anyone in from %s, and ends the session it made", async (_label, data) => {
    auth.exchangeCodeForSession.mockResolvedValue({ data, error: null });

    expect(await completeEmailLink(params({ code: HASH }))).toEqual({ kind: "invalid" });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("is invalid when the provider refuses the token (expired, or used already)", async () => {
    auth.verifyOtp.mockResolvedValue({ data: {}, error: new Error("expired") });

    expect(await completeEmailLink(params({ token_hash: HASH, type: "recovery" }))).toEqual({
      kind: "invalid",
    });
  });

  it("is invalid when the provider refuses the code", async () => {
    auth.exchangeCodeForSession.mockResolvedValue({ data: {}, error: new Error("no verifier") });

    expect(await completeEmailLink(params({ code: HASH }))).toEqual({ kind: "invalid" });
  });

  it("logs why a link was refused, as the provider's code and never its message", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    auth.verifyOtp.mockResolvedValue({
      data: {},
      error: Object.assign(new Error("Token has expired: someone@example.com"), {
        code: "otp_expired",
      }),
    });

    await completeEmailLink(params({ token_hash: HASH, type: "recovery" }));

    expect(warned).toHaveBeenCalledWith(expect.any(String), "otp_expired");
    expect(JSON.stringify(warned.mock.calls)).not.toContain("someone@example.com");
  });

  it("is invalid, and asks the provider nothing, when the link carries nothing", async () => {
    expect(await completeEmailLink(params({}))).toEqual({ kind: "invalid" });
    expect(
      await completeEmailLink(params({ error: "access_denied", error_code: "otp_expired" })),
    ).toEqual({ kind: "invalid" });
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it.each(["signup", "magiclink", "email_change", "sms", ""])(
    "does not sign anyone in from a %j link",
    async (type) => {
      expect(await completeEmailLink(params({ token_hash: HASH, type }))).toEqual({
        kind: "invalid",
      });
      expect(auth.verifyOtp).not.toHaveBeenCalled();
    },
  );

  it("does not take a token without a type for a recovery", async () => {
    expect(await completeEmailLink(params({ token_hash: HASH }))).toEqual({ kind: "invalid" });
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("refuses a value that is far too long before it reaches the provider", async () => {
    const huge = "a".repeat(5000);

    expect(await completeEmailLink(params({ code: huge }))).toEqual({ kind: "invalid" });
    expect(await completeEmailLink(params({ token_hash: huge, type: "recovery" }))).toEqual({
      kind: "invalid",
    });
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("never takes the destination from the link", async () => {
    const outcome = await completeEmailLink(
      params({
        token_hash: HASH,
        type: "recovery",
        next: "https://evil.example/",
        redirect_to: "//x",
      }),
    );

    expect(outcome).toEqual({ kind: "ok", destination: "/reset-password" });
  });

  it("is invalid, not an error page, when the provider cannot be reached", async () => {
    auth.verifyOtp.mockRejectedValue(new Error("network"));

    expect(await completeEmailLink(params({ token_hash: HASH, type: "recovery" }))).toEqual({
      kind: "invalid",
    });
  });
});

describe("an invitation link that the provider refuses", () => {
  it("is invalid when the token is expired or used already", async () => {
    auth.verifyOtp.mockResolvedValue({ data: {}, error: new Error("expired") });

    expect(await completeEmailLink(params({ token_hash: HASH, type: "invite" }))).toEqual({
      kind: "invalid",
    });
  });

  it("a code is never taken for an invitation: it came back through this browser's own request", async () => {
    auth.exchangeCodeForSession.mockResolvedValue({
      data: { session: {}, user: {}, redirectType: "invite" },
      error: null,
    });

    expect(await completeEmailLink(params({ code: HASH }))).toEqual({ kind: "invalid" });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });
});
