import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const navigation = vi.hoisted(() => ({
  redirect: vi.fn((to: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), {
      digest: `NEXT_REDIRECT;replace;${to};307;`,
      to,
    });
  }),
}));
vi.mock("next/navigation", () => navigation);

const cookieStore = vi.hoisted(() => ({ delete: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => cookieStore }));

const supabase = vi.hoisted(() => ({ signOut: vi.fn() }));
vi.mock("../lib/supabase/server", () => ({
  createClient: async () => ({ auth: { signOut: supabase.signOut } }),
}));

const api = vi.hoisted(() => ({
  postErasure: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => api);
vi.mock("../lib/api/session", () => ({ MERCHANT_COOKIE: "acme_merchant" }));
vi.mock("../lib/env", () => ({ usePreviewFixtures: false }));

import { deleteAccount } from "../lib/account-actions";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

const confirmed = { confirm: "delete" };

/** What redirect() was asked for, or undefined if the action returned normally. */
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
  api.postErasure.mockResolvedValue({ ok: true });
  supabase.signOut.mockResolvedValue({ error: null });
});

describe("deleteAccount", () => {
  it.each([
    ["nothing typed", ""],
    ["another word", "remove"],
    ["part of the word", "del"],
    ["the word and more", "delete my account"],
  ])("asks for the word again, and asks the API for nothing, when %s", async (_why, typed) => {
    const state = await deleteAccount({}, form({ confirm: typed }));

    expect(state.error).toMatch(/type "delete"/i);
    expect(api.postErasure).not.toHaveBeenCalled();
  });

  it.each(["delete", "Delete", "  DELETE "])("accepts %j", async (typed) => {
    const to = await redirectedTo(() => deleteAccount({}, form({ confirm: typed })));

    expect(api.postErasure).toHaveBeenCalledTimes(1);
    expect(to).toBe("/login?erased=1");
  });

  it("on success ends the session here too and goes to the sign-in page with a notice", async () => {
    const to = await redirectedTo(() => deleteAccount({}, form(confirmed)));

    expect(to).toBe("/login?erased=1");
    expect(cookieStore.delete).toHaveBeenCalledWith("acme_merchant");
    expect(supabase.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("still goes to the sign-in page if the identity provider no longer knows the session", async () => {
    supabase.signOut.mockRejectedValue(new Error("session not found"));

    const to = await redirectedTo(() => deleteAccount({}, form(confirmed)));

    expect(to).toBe("/login?erased=1");
  });

  it("never takes whose account it is from the form: the API reads it from the token", async () => {
    await redirectedTo(() =>
      deleteAccount({}, form({ ...confirmed, user_id: "someone-else", userId: "someone-else" })),
    );

    expect(api.postErasure).toHaveBeenCalledWith();
  });

  it("sends the person to enter a code when the second factor is missing, and back to the account page", async () => {
    api.postErasure.mockResolvedValue({ ok: false, status: 403, code: "step_up_required" });

    const to = await redirectedTo(() => deleteAccount({}, form(confirmed)));

    expect(to).toBe("/step-up?next=%2Faccount");
    expect(supabase.signOut).not.toHaveBeenCalled();
  });

  it("shows why a sole owner cannot leave, and signs nobody out", async () => {
    api.postErasure.mockResolvedValue({ ok: false, status: 409, code: "last_owner" });

    const state = await deleteAccount({}, form(confirmed));

    expect(state.error).toMatch(/only owner/i);
    expect(state.retry).toBe(false);
    expect(cookieStore.delete).not.toHaveBeenCalled();
    expect(supabase.signOut).not.toHaveBeenCalled();
  });

  it("when only the login could not be deleted, says so and offers to try again, without signing out", async () => {
    api.postErasure.mockResolvedValue({
      ok: false,
      status: 502,
      code: "identity_deletion_failed",
    });

    const state = await deleteAccount({}, form(confirmed));

    expect(state.error).toMatch(/data was removed/i);
    expect(state.retry).toBe(true);
    expect(supabase.signOut).not.toHaveBeenCalled();
  });

  it("goes to sign-in when the API no longer accepts the session", async () => {
    api.postErasure.mockRejectedValue(new api.UnauthorizedError("rejected"));

    const to = await redirectedTo(() => deleteAccount({}, form(confirmed)));

    expect(to).toBe("/login");
  });

  it("does not let an unexpected failure pass for a success", async () => {
    api.postErasure.mockRejectedValue(new Error("boom"));

    await expect(deleteAccount({}, form(confirmed))).rejects.toThrow("boom");
    expect(supabase.signOut).not.toHaveBeenCalled();
  });
});
