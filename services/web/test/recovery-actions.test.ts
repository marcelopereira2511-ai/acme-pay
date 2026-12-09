import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// next/navigation's redirect() works by throwing; the mock throws the same shape, so a catch that
// swallowed it would show here.
const navigation = vi.hoisted(() => ({
  redirect: vi.fn((to: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  }),
}));
vi.mock("next/navigation", () => navigation);

const env = vi.hoisted(() => ({ usePreviewFixtures: false }));
vi.mock("../lib/env", () => env);

const api = vi.hoisted(() => ({
  postRecoveryCodes: vi.fn(),
  postAuthenticatorRecovery: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => api);

const auth = vi.hoisted(() => ({ getUser: vi.fn(), signInWithPassword: vi.fn() }));
vi.mock("../lib/supabase/server", () => ({ createClient: async () => ({ auth }) }));

import { createRecoveryCodes, recoverAuthenticator } from "../lib/recovery-actions";

const CODE = "ABCD-EFGH-JKLM-NPQR";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

async function destination(work: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await work();
  } catch (error) {
    return (error as { to?: string }).to;
  }
  return undefined;
}

let userCounter = 0;
/** A different person each test: the attempt counter lives for the whole process. */
function signInAsNewUser(email: string | null = "person@example.test"): void {
  userCounter += 1;
  auth.getUser.mockResolvedValue({
    data: { user: { id: `user-${userCounter}`, email: email ?? undefined } },
    error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  env.usePreviewFixtures = false;
  signInAsNewUser();
  auth.signInWithPassword.mockResolvedValue({ data: { session: {} }, error: null });
  api.postRecoveryCodes.mockResolvedValue({ ok: true, codes: [CODE] });
  api.postAuthenticatorRecovery.mockResolvedValue({ ok: true });
});

describe("createRecoveryCodes", () => {
  it("gives the codes back to be shown once", async () => {
    const state = await createRecoveryCodes({});

    expect(state).toEqual({ codes: [CODE] });
  });

  it("sends a missing second factor to the code screen and back to the same page", async () => {
    api.postRecoveryCodes.mockResolvedValue({ ok: false, status: 403, code: "step_up_required" });

    const to = await destination(() => createRecoveryCodes({}));

    expect(to).toBe("/step-up?next=%2Faccount%2Frecovery-codes");
  });

  it("sends an expired session to sign-in", async () => {
    api.postRecoveryCodes.mockRejectedValue(new api.UnauthorizedError("no"));

    expect(await destination(() => createRecoveryCodes({}))).toBe("/login");
  });

  it("shows a refusal in words written here", async () => {
    api.postRecoveryCodes.mockResolvedValue({ ok: false, status: 429, code: "rate_limited" });

    const state = await createRecoveryCodes({});

    expect(state.error).toMatch(/wait/i);
    expect(state.codes).toBeUndefined();
  });
});

describe("recoverAuthenticator", () => {
  const valid = { password: "correct horse battery", code: CODE };

  it("confirms the password, spends the code, and sends the person to set a new app up", async () => {
    const to = await destination(() => recoverAuthenticator({}, form(valid)));

    expect(to).toBe("/set-up-authenticator");
    expect(auth.signInWithPassword).toHaveBeenCalledWith({
      email: "person@example.test",
      password: "correct horse battery",
    });
    expect(api.postAuthenticatorRecovery).toHaveBeenCalledWith(CODE);
  });

  it("confirms the password before it looks at the code, so a wrong password spends nothing", async () => {
    auth.signInWithPassword.mockResolvedValue({
      data: { session: null },
      error: Object.assign(new Error("Invalid login credentials"), { status: 400 }),
    });

    const state = await recoverAuthenticator({}, form(valid));

    expect(state.error).toMatch(/password/i);
    expect(state.field).toBe("password");
    expect(api.postAuthenticatorRecovery).not.toHaveBeenCalled();
  });

  it("does not tell a wrong password from anything else in the identity provider's own words", async () => {
    auth.signInWithPassword.mockResolvedValue({
      data: { session: null },
      error: Object.assign(new Error("secret internal detail"), { status: 500 }),
    });

    const state = await recoverAuthenticator({}, form(valid));

    expect(JSON.stringify(state)).not.toContain("secret internal detail");
    expect(api.postAuthenticatorRecovery).not.toHaveBeenCalled();
  });

  it("says when the identity provider is asking us to slow down", async () => {
    auth.signInWithPassword.mockResolvedValue({
      data: { session: null },
      error: Object.assign(new Error("rate"), { status: 429 }),
    });

    const state = await recoverAuthenticator({}, form(valid));

    expect(state.error).toMatch(/wait/i);
  });

  it("marks the code field when the code did not work", async () => {
    api.postAuthenticatorRecovery.mockResolvedValue({
      ok: false,
      status: 403,
      code: "recovery_code_invalid",
    });

    const state = await recoverAuthenticator({}, form(valid));

    expect(state.error).toMatch(/did not work/);
    expect(state.field).toBe("code");
  });

  it("says when this deployment cannot do it", async () => {
    api.postAuthenticatorRecovery.mockResolvedValue({
      ok: false,
      status: 503,
      code: "recovery_unavailable",
    });

    const state = await recoverAuthenticator({}, form(valid));

    expect(state.error).toMatch(/Supabase/);
  });

  it("sends an expired session to sign-in, from either step", async () => {
    api.postAuthenticatorRecovery.mockRejectedValue(new api.UnauthorizedError("no"));
    expect(await destination(() => recoverAuthenticator({}, form(valid)))).toBe("/login");

    signInAsNewUser();
    auth.getUser.mockResolvedValue({ data: { user: null }, error: new Error("no session") });
    expect(await destination(() => recoverAuthenticator({}, form(valid)))).toBe("/login");
  });

  it.each([
    ["no password", { password: "", code: CODE }],
    ["no code", { password: "x", code: "" }],
    ["a code of absurd length", { password: "x", code: "A".repeat(500) }],
    ["a password of absurd length", { password: "x".repeat(5000), code: CODE }],
  ])("refuses %s before anything is asked of anyone", async (_label, fields) => {
    const state = await recoverAuthenticator({}, form(fields));

    expect(state.error).toBeDefined();
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
    expect(api.postAuthenticatorRecovery).not.toHaveBeenCalled();
  });

  it("refuses an account that has no address to sign in with", async () => {
    signInAsNewUser(null);

    const state = await recoverAuthenticator({}, form(valid));

    expect(state.error).toBeDefined();
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("makes a person wait after too many tries, and counts a wrong password as one", async () => {
    auth.signInWithPassword.mockResolvedValue({
      data: { session: null },
      error: Object.assign(new Error("Invalid login credentials"), { status: 400 }),
    });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await recoverAuthenticator({}, form(valid));
    }
    auth.signInWithPassword.mockClear();

    const state = await recoverAuthenticator({}, form(valid));

    expect(state.error).toMatch(/Wait \d+ minutes?/);
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("is not available in the preview build", async () => {
    env.usePreviewFixtures = true;

    const state = await recoverAuthenticator({}, form(valid));

    expect(state.error).toMatch(/preview/);
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });
});
