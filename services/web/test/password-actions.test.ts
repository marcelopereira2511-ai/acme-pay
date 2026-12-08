import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const navigation = vi.hoisted(() => ({
  redirect: vi.fn((to: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  }),
}));
vi.mock("next/navigation", () => navigation);

const auth = vi.hoisted(() => ({
  resetPasswordForEmail: vi.fn(),
  getClaims: vi.fn(),
  updateUser: vi.fn(),
  signOut: vi.fn(),
}));
const supabase = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock("../lib/supabase/server", () => supabase);

const proof = vi.hoisted(() => ({ verifyLoginProof: vi.fn() }));
vi.mock("../lib/altcha", () => proof);

const factor = vi.hoisted(() => ({ authenticatorState: vi.fn() }));
vi.mock("../lib/second-factor", () => factor);

const env = vi.hoisted(() => ({ preview: false, getSiteUrl: vi.fn() }));
vi.mock("../lib/env", () => ({
  get usePreviewFixtures() {
    return env.preview;
  },
  getSiteUrl: env.getSiteUrl,
}));

import {
  changePassword,
  requestPasswordReset,
  setNewPassword,
  setPasswordFromInvitation,
} from "../lib/password-actions";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

const GOOD = "correct horse battery";
const NEW_PASSWORD = form({ password: GOOD, confirm: GOOD });
const nowSeconds = (): number => Math.floor(Date.now() / 1000);

function claimsFor(amr: readonly { method: string; timestamp: number }[], aal = "aal2") {
  return { data: { claims: { sub: "u-1", aal, amr } }, error: null };
}

const MIN_RESET_MS = 1500;

beforeEach(() => {
  vi.clearAllMocks();
  env.preview = false;
  env.getSiteUrl.mockReturnValue("http://127.0.0.1:3000");
  proof.verifyLoginProof.mockResolvedValue(true);
  supabase.createClient.mockImplementation(async () => ({ auth }));
  auth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
  auth.getClaims.mockResolvedValue(claimsFor([{ method: "totp", timestamp: nowSeconds() - 5 }]));
  auth.updateUser.mockResolvedValue({ data: { user: {} }, error: null });
  auth.signOut.mockResolvedValue({ error: null });
  factor.authenticatorState.mockResolvedValue("ready");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("requestPasswordReset", () => {
  const ASK = { email: "person@example.com", altcha: "solved" };

  // Every answer to a request that reached the provider waits for a minimum time, so these
  // run on a clock that is moved by hand.
  async function ask(fields: Record<string, string> = ASK) {
    vi.useFakeTimers();
    const answer = requestPasswordReset({}, form(fields));
    await vi.advanceTimersByTimeAsync(MIN_RESET_MS);
    return answer;
  }

  it("asks the provider to send the link, and says so", async () => {
    const result = await ask();

    expect(result).toEqual({ sent: true });
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith("person@example.com", {
      redirectTo: "http://127.0.0.1:3000/auth/callback",
    });
  });

  it("builds the link's address from the configured site, never from the request", async () => {
    env.getSiteUrl.mockReturnValue("https://acme-pay.example");

    await ask();

    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith(expect.any(String), {
      redirectTo: "https://acme-pay.example/auth/callback",
    });
  });

  it("asks through a client that does not delete cookies, so a refusal leaves the same ones as an acceptance", async () => {
    await ask();

    expect(supabase.createClient).toHaveBeenCalledWith({ dropCookieDeletions: true });
  });

  it("trims and lowercases the address before asking", async () => {
    await ask({ ...ASK, email: "  Person@Example.COM " });

    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith(
      "person@example.com",
      expect.anything(),
    );
  });

  it("does not use up a challenge on an address that is not one", async () => {
    const result = await requestPasswordReset({}, form({ ...ASK, email: "nope" }));

    expect(result.error).toMatch(/email address/);
    expect(proof.verifyLoginProof).not.toHaveBeenCalled();
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("asks the provider nothing without a solved challenge", async () => {
    proof.verifyLoginProof.mockResolvedValue(false);

    const result = await requestPasswordReset({}, form(ASK));

    expect(result.error).toMatch(/security check/);
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("says so, and asks nothing, when the check is not set up", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    proof.verifyLoginProof.mockRejectedValue(
      Object.assign(new Error("no secret"), { name: "ConfigError" }),
    );

    const result = await requestPasswordReset({}, form(ASK));

    expect(result.error).toMatch(/not available/);
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith(expect.any(String), "ConfigError");
  });

  it("says so, and sends nothing, when the site's address is not configured", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    env.getSiteUrl.mockImplementation(() => {
      throw Object.assign(new Error("SITE_URL is not set"), { name: "ConfigError" });
    });

    const result = await requestPasswordReset({}, form(ASK));

    expect(result.error).toMatch(/not available/);
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith(expect.any(String), "ConfigError");
  });

  it.each([
    ["an address with no account", { status: 400, code: "user_not_found" }],
    ["a person asking again too soon", { status: 429, code: "over_email_send_rate_limit" }],
    ["a refusal for another reason", { status: 422, code: "validation_failed" }],
    [
      "an address the built-in sender will not write to",
      { status: 400, code: "email_address_not_authorized" },
    ],
  ])("gives the same answer for %s, so it never says who has an account", async (_label, error) => {
    auth.resetPasswordForEmail.mockResolvedValue({ data: null, error });

    expect(await ask()).toEqual({ sent: true });
  });

  it.each([
    ["the provider failing", { data: null, error: { status: 500 } }],
    [
      "the provider being out of reach, as the library reports it",
      { data: null, error: { status: 0 } },
    ],
    ["an error with no status at all", { data: null, error: {} }],
  ])("does not claim to have sent anything on %s", async (_label, answer) => {
    auth.resetPasswordForEmail.mockResolvedValue(answer);

    const result = await ask();

    expect(result.sent).toBeUndefined();
    expect(result.error).toMatch(/could not send/i);
  });

  it("does not claim to have sent anything when the request itself breaks", async () => {
    auth.resetPasswordForEmail.mockRejectedValue(new Error("network"));

    const result = await ask();

    expect(result.sent).toBeUndefined();
    expect(result.error).toMatch(/could not send/i);
  });

  it("takes at least the minimum time to answer, whatever the provider said", async () => {
    vi.useFakeTimers();
    let answered = false;
    const pending = requestPasswordReset({}, form(ASK)).then((result) => {
      answered = true;
      return result;
    });

    await vi.advanceTimersByTimeAsync(MIN_RESET_MS - 1);
    expect(answered).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await pending).toEqual({ sent: true });
  });

  it("is not available in the preview build, which has no provider", async () => {
    env.preview = true;

    const result = await requestPasswordReset({}, form(ASK));

    expect(result.error).toMatch(/preview/);
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });
});

// The same rules, entered from two places: the page the e-mailed link leads to, and the
// account page. They differ in where a missing session or code sends the person, where a
// success ends, and whether an account with no authenticator is asked for a code.
describe.each([
  {
    name: "the new-password page",
    action: setNewPassword,
    page: "/reset-password",
    noSession: "/forgot-password?link=invalid",
    done: (_ended: boolean) => "/payments",
    asksWithoutAuthenticator: false,
  },
  {
    name: "the page an invitation leads to",
    action: setPasswordFromInvitation,
    page: "/welcome",
    noSession: "/forgot-password?link=invalid",
    done: (_ended: boolean) => "/invitations",
    asksWithoutAuthenticator: false,
  },
  {
    name: "changing the password in the account page",
    action: changePassword,
    page: "/account/password",
    noSession: "/login",
    done: (ended: boolean) =>
      ended ? "/account?password=changed" : "/account?password=changed_sessions_open",
    asksWithoutAuthenticator: true,
  },
])(
  "setting a new password from $name",
  ({ action, page, noSession, done, asksWithoutAuthenticator }) => {
    const stepUp = `/step-up?next=${encodeURIComponent(page)}`;
    const recoveryOnly = () => claimsFor([{ method: "recovery", timestamp: nowSeconds() }], "aal1");

    it("sets it, asks the provider to end the other sessions, and goes on", async () => {
      await expect(action({}, NEW_PASSWORD)).rejects.toMatchObject({ to: done(true) });

      expect(auth.updateUser).toHaveBeenCalledWith({ password: GOOD });
      expect(auth.signOut).toHaveBeenCalledWith({ scope: "others" });
    });

    it("refuses a password that breaks the policy before it asks the provider anything", async () => {
      const result = await action({}, form({ password: "short", confirm: "short" }));

      expect(result.error).toMatch(/at least 12/);
      expect(auth.getClaims).not.toHaveBeenCalled();
      expect(auth.updateUser).not.toHaveBeenCalled();
    });

    it("refuses two different entries", async () => {
      const result = await action({}, form({ password: GOOD, confirm: `${GOOD}!` }));

      expect(result.error).toMatch(/do not match/);
      expect(auth.updateUser).not.toHaveBeenCalled();
    });

    it("goes back to the start when there is no session", async () => {
      auth.getClaims.mockResolvedValue({ data: null, error: null });

      await expect(action({}, NEW_PASSWORD)).rejects.toMatchObject({ to: noSession });
      expect(auth.updateUser).not.toHaveBeenCalled();
    });

    it("goes back to the start when the session cannot be read", async () => {
      auth.getClaims.mockResolvedValue({ data: null, error: new Error("bad token") });

      await expect(action({}, NEW_PASSWORD)).rejects.toMatchObject({ to: noSession });
      expect(auth.updateUser).not.toHaveBeenCalled();
    });

    it("asks for a code first from an account that has an authenticator and no recent code", async () => {
      auth.getClaims.mockResolvedValue(recoveryOnly());

      await expect(action({}, NEW_PASSWORD)).rejects.toMatchObject({ to: stepUp });
      expect(auth.updateUser).not.toHaveBeenCalled();
    });

    it("does not count an old code", async () => {
      auth.getClaims.mockResolvedValue(
        claimsFor([{ method: "totp", timestamp: nowSeconds() - 3600 }]),
      );

      await expect(action({}, NEW_PASSWORD)).rejects.toMatchObject({ to: stepUp });
      expect(auth.updateUser).not.toHaveBeenCalled();
    });

    it("does not count a recent code in a session that is not at the second level", async () => {
      auth.getClaims.mockResolvedValue(
        claimsFor([{ method: "totp", timestamp: nowSeconds() - 5 }], "aal1"),
      );

      await expect(action({}, NEW_PASSWORD)).rejects.toMatchObject({ to: stepUp });
      expect(auth.updateUser).not.toHaveBeenCalled();
    });

    it("asks for a code when it cannot tell whether the account has an authenticator", async () => {
      factor.authenticatorState.mockResolvedValue("unavailable");
      auth.getClaims.mockResolvedValue(recoveryOnly());

      await expect(action({}, NEW_PASSWORD)).rejects.toMatchObject({ to: stepUp });
      expect(auth.updateUser).not.toHaveBeenCalled();
    });

    it(
      asksWithoutAuthenticator
        ? "asks an account with no authenticator for a code too, which sends it to set one up"
        : "does not ask for a code from an account that has no authenticator to ask it of",
      async () => {
        factor.authenticatorState.mockResolvedValue("missing");
        auth.getClaims.mockResolvedValue(recoveryOnly());

        await expect(action({}, NEW_PASSWORD)).rejects.toMatchObject({
          to: asksWithoutAuthenticator ? stepUp : done(true),
        });
        expect(auth.updateUser).toHaveBeenCalledTimes(asksWithoutAuthenticator ? 0 : 1);
      },
    );

    it("asks for a code when the provider says the session is not at the second level", async () => {
      auth.updateUser.mockResolvedValue({
        data: null,
        error: { status: 403, code: "insufficient_aal", message: "AAL2 session is required" },
      });

      await expect(action({}, NEW_PASSWORD)).rejects.toMatchObject({ to: stepUp });
      expect(auth.signOut).not.toHaveBeenCalled();
    });

    it("says what is wrong when the provider refuses the password, and ends nothing", async () => {
      auth.updateUser.mockResolvedValue({
        data: null,
        error: { status: 422, code: "same_password" },
      });

      const result = await action({}, NEW_PASSWORD);

      expect(result.error).toMatch(/not used before/);
      expect(auth.signOut).not.toHaveBeenCalled();
    });

    it("goes back to the start when the provider no longer knows the session", async () => {
      auth.updateUser.mockResolvedValue({ data: null, error: { status: 401, code: "bad_jwt" } });

      await expect(action({}, NEW_PASSWORD)).rejects.toMatchObject({ to: noSession });
    });

    it("goes back to the start when the provider says there is no session at all", async () => {
      auth.updateUser.mockResolvedValue({
        data: null,
        error: { status: 400, name: "AuthSessionMissingError" },
      });

      await expect(action({}, NEW_PASSWORD)).rejects.toMatchObject({ to: noSession });
    });

    it("never passes the provider's own words on to the page", async () => {
      auth.updateUser.mockResolvedValue({
        data: null,
        error: {
          status: 500,
          message: "duplicate key value violates unique constraint users_pkey",
        },
      });

      const result = await action({}, NEW_PASSWORD);

      expect(result.error).toMatch(/Try again later/);
      expect(result.error).not.toMatch(/duplicate key/);
    });

    it("still goes on, and says the other sessions are open, when ending them fails", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

      auth.signOut.mockResolvedValue({
        error: Object.assign(new Error("down"), { name: "AuthApiError" }),
      });
      await expect(action({}, NEW_PASSWORD)).rejects.toMatchObject({ to: done(false) });
      auth.signOut.mockRejectedValue(new Error("network"));
      await expect(action({}, NEW_PASSWORD)).rejects.toMatchObject({ to: done(false) });

      // The kind of failure is logged, never its message.
      expect(logged).toHaveBeenCalledWith(expect.any(String), "AuthApiError");
      expect(JSON.stringify(logged.mock.calls)).not.toContain("down");
    });

    it("is not available in the preview build, which has no provider", async () => {
      env.preview = true;

      const result = await action({}, NEW_PASSWORD);

      expect(result.error).toMatch(/preview/);
      expect(auth.getClaims).not.toHaveBeenCalled();
    });
  },
);
