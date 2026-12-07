import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const auth = vi.hoisted(() => ({ verifyOtp: vi.fn(), exchangeCodeForSession: vi.fn() }));
vi.mock("../lib/supabase/server", () => ({ createClient: async () => ({ auth }) }));

import { completeEmailLink } from "../lib/email-link";

const HASH = "pkce_0123456789abcdef0123456789abcdef";

function params(query: Record<string, string>): URLSearchParams {
  return new URLSearchParams(query);
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.verifyOtp.mockResolvedValue({ data: {}, error: null });
  auth.exchangeCodeForSession.mockResolvedValue({ data: {}, error: null });
});

describe("completeEmailLink", () => {
  it("turns the token in a recovery link into a session, and goes to the new-password page", async () => {
    const outcome = await completeEmailLink(params({ token_hash: HASH, type: "recovery" }));

    expect(outcome).toEqual({ kind: "ok", destination: "/reset-password" });
    expect(auth.verifyOtp).toHaveBeenCalledWith({ type: "recovery", token_hash: HASH });
  });

  it("exchanges the code of a link that came back through the provider", async () => {
    const outcome = await completeEmailLink(params({ code: HASH }));

    expect(outcome).toEqual({ kind: "ok", destination: "/reset-password" });
    expect(auth.exchangeCodeForSession).toHaveBeenCalledWith(HASH);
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

  it("is invalid, and asks the provider nothing, when the link carries nothing", async () => {
    expect(await completeEmailLink(params({}))).toEqual({ kind: "invalid" });
    expect(
      await completeEmailLink(params({ error: "access_denied", error_code: "otp_expired" })),
    ).toEqual({ kind: "invalid" });
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it.each(["signup", "magiclink", "email_change", "invite", "sms", ""])(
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
