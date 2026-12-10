import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const navigation = vi.hoisted(() => ({
  redirect: vi.fn((to: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  }),
}));
vi.mock("next/navigation", () => navigation);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

const api = vi.hoisted(() => {
  class UnauthorizedError extends Error {}
  class AccountErasedError extends UnauthorizedError {}
  class SessionExpiredError extends UnauthorizedError {}
  return { getMe: vi.fn(), UnauthorizedError, AccountErasedError, SessionExpiredError };
});
vi.mock("../lib/api/client", () => api);

const factor = vi.hoisted(() => ({ authenticatorState: vi.fn() }));
vi.mock("../lib/second-factor", () => factor);

import { accountState, requireActive, requireSession } from "../lib/api/session";

const ME = {
  user_id: "u-1",
  assurance_level: "aal1",
  terms: { current_version: "2026-11-15", accepted: true },
  memberships: [],
};

async function redirectedTo(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    return (error as { to?: string }).to;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getMe.mockResolvedValue(ME);
  factor.authenticatorState.mockResolvedValue("ready");
});

// The sequence that must not loop: an erasure stops before the identity provider
// is reached, the person's data is gone and their sign-in still works. Every
// page asks who they are, and the API answers 401 with the code account_erased.
describe("an account that was erased but can still sign in", () => {
  it("is sent to the account page by every page that needs a session, not to sign-in", async () => {
    api.getMe.mockRejectedValue(new api.AccountErasedError("erased"));

    expect(await redirectedTo(() => requireSession())).toBe("/account");
  });

  it("is shown the account page as it is, so it can finish deleting its sign-in", async () => {
    api.getMe.mockRejectedValue(new api.AccountErasedError("erased"));

    expect(await accountState()).toEqual({ kind: "erased" });
    expect(navigation.redirect).not.toHaveBeenCalled();
  });
});

describe("any other session that the API refuses", () => {
  it("is sent to sign-in", async () => {
    api.getMe.mockRejectedValue(new api.UnauthorizedError("no"));

    expect(await redirectedTo(() => requireSession())).toBe("/login");
  });

  it("is sent to sign-in from the account page too", async () => {
    api.getMe.mockRejectedValue(new api.UnauthorizedError("no"));

    expect(await redirectedTo(() => accountState())).toBe("/login");
  });

  it("does not hide an unexpected failure", async () => {
    api.getMe.mockRejectedValue(new Error("boom"));

    await expect(requireSession()).rejects.toThrow("boom");
    await expect(accountState()).rejects.toThrow("boom");
  });
});

describe("the account page's state for someone who can sign in", () => {
  it("is the account itself, with no merchant needed and no terms needed", async () => {
    api.getMe.mockResolvedValue({ ...ME, terms: { ...ME.terms, accepted: false } });

    const state = await accountState();

    expect(state.kind).toBe("active");
    expect(navigation.redirect).not.toHaveBeenCalled();
  });
});

// F5: sign-in is password-only, so a new account has no second factor until it adds
// one, and whoever holds a stolen password could add theirs first. The dashboard
// therefore does not open for an account that has not set up its authenticator app.
describe("the dashboard for an account without an authenticator app", () => {
  const MEMBER = { ...ME, memberships: [{ merchant_id: "m-1", role: "owner" }] };

  beforeEach(() => {
    api.getMe.mockResolvedValue(MEMBER);
  });

  it("opens for an account that has one", async () => {
    const active = await requireActive();

    expect(active.merchant).toEqual({ merchant_id: "m-1", role: "owner" });
  });

  it("sends an account with no app to set one up", async () => {
    factor.authenticatorState.mockResolvedValue("missing");

    expect(await redirectedTo(() => requireActive())).toBe("/set-up-authenticator");
  });

  it("does not open it when the factors could not be checked", async () => {
    factor.authenticatorState.mockResolvedValue("unavailable");

    expect(await redirectedTo(() => requireActive())).toBe("/set-up-authenticator");
  });

  it("asks for the terms first, and for a merchant before that", async () => {
    factor.authenticatorState.mockResolvedValue("missing");
    api.getMe.mockResolvedValue({ ...MEMBER, terms: { ...ME.terms, accepted: false } });
    expect(await redirectedTo(() => requireActive())).toBe("/terms");

    api.getMe.mockResolvedValue({ ...ME, memberships: [] });
    expect(await redirectedTo(() => requireActive())).toBe("/no-merchant");
  });

  it("does not gate the account page, which an account without an app must still reach", async () => {
    factor.authenticatorState.mockResolvedValue("missing");

    expect((await accountState()).kind).toBe("active");
    expect(factor.authenticatorState).not.toHaveBeenCalled();
  });
});

// A genuine token whose session has lasted too long (ADR 0047) is an unauthorized error like any
// other: every page sends it to sign-in, where the login page says why.
describe("a session that has lasted too long", () => {
  it("is sent to sign-in by every page that needs a session", async () => {
    api.getMe.mockRejectedValue(new api.SessionExpiredError("ended"));

    expect(await redirectedTo(() => requireSession())).toBe("/login");
  });

  it("is sent to sign-in by the account page too", async () => {
    api.getMe.mockRejectedValue(new api.SessionExpiredError("ended"));

    expect(await redirectedTo(() => accountState())).toBe("/login");
  });
});
