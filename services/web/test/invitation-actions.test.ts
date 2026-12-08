import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// next/navigation's redirect() works by throwing; the mock throws the same shape, so a
// catch that swallowed it would show here.
const navigation = vi.hoisted(() => ({
  redirect: vi.fn((to: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  }),
}));
vi.mock("next/navigation", () => navigation);
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock("next/cache", () => cache);

const MERCHANT = "00000000-0000-4000-8000-000000000001";
const INVITATION = "22222222-2222-4222-8222-222222222222";

const api = vi.hoisted(() => ({
  postInvitation: vi.fn(),
  deleteInvitation: vi.fn(),
  answerInvitation: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => api);
vi.mock("../lib/api/session", () => ({
  requireActive: async () => ({ merchant: { merchant_id: MERCHANT, role: "owner" } }),
}));

import {
  acceptInvitation,
  declineInvitation,
  revokeInvitation,
  sendInvitation,
} from "../lib/invitation-actions";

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

beforeEach(() => {
  vi.clearAllMocks();
  api.postInvitation.mockResolvedValue({ ok: true });
  api.deleteInvitation.mockResolvedValue({ ok: true });
  api.answerInvitation.mockResolvedValue({ ok: true });
});

describe("sendInvitation", () => {
  it("invites for the merchant in the session, and asks the page to show it", async () => {
    const state = await sendInvitation(
      MERCHANT,
      {},
      form({ email: " Person@Example.com ", role: "analyst" }),
    );

    expect(state).toEqual({ done: true });
    expect(api.postInvitation).toHaveBeenCalledWith(MERCHANT, "person@example.com", "analyst");
    expect(cache.revalidatePath).toHaveBeenCalledWith("/team");
  });

  it("takes the merchant from the session, never from the form", async () => {
    await sendInvitation(
      MERCHANT,
      {},
      form({
        email: "p@example.com",
        role: "support",
        merchant_id: "99999999-9999-4999-8999-999999999999",
      }),
    );

    expect(api.postInvitation).toHaveBeenCalledWith(MERCHANT, "p@example.com", "support");
  });

  it("refuses a page that shows another merchant from the one in the session, and asks nothing", async () => {
    const state = await sendInvitation(
      "99999999-9999-4999-8999-999999999999",
      {},
      form({ email: "p@example.com", role: "support" }),
    );

    expect(state.error).toMatch(/different merchant/);
    expect(api.postInvitation).not.toHaveBeenCalled();
  });

  it.each([
    ["no address", { role: "analyst" }],
    ["an address that is not one", { email: "nope", role: "analyst" }],
    ["a role that does not exist", { email: "p@example.com", role: "superuser" }],
    ["no role", { email: "p@example.com" }],
  ])("refuses %s without asking the API", async (_label, fields) => {
    const state = await sendInvitation(MERCHANT, {}, form(fields));

    expect(state.error).toBeTruthy();
    expect(state.field).toBe("email");
    expect(api.postInvitation).not.toHaveBeenCalled();
  });

  it("sends a person with no recent code to enter one, and back to the team", async () => {
    api.postInvitation.mockResolvedValue({ ok: false, status: 403, code: "step_up_required" });

    const to = await destination(() =>
      sendInvitation(MERCHANT, {}, form({ email: "p@example.com", role: "analyst" })),
    );

    expect(to).toBe("/step-up?next=%2Fteam");
  });

  it("tells the person in its own words when the API refuses, and says the address is what is refused", async () => {
    api.postInvitation.mockResolvedValue({ ok: false, status: 409, code: "already_registered" });

    const state = await sendInvitation(
      MERCHANT,
      {},
      form({ email: "p@example.com", role: "analyst" }),
    );

    expect(state.error).toContain("already has an account");
    expect(state.field).toBe("email");
  });

  it("does not point at the address for a failure that is not about it", async () => {
    api.postInvitation.mockResolvedValue({ ok: false, status: 429, code: "rate_limited" });

    const state = await sendInvitation(
      MERCHANT,
      {},
      form({ email: "p@example.com", role: "analyst" }),
    );

    expect(state.error).toContain("Wait a minute");
    expect(state.field).toBeUndefined();
  });

  it("only refreshes the team page when what it showed is out of date, not for a passing failure", async () => {
    api.postInvitation.mockResolvedValue({
      ok: false,
      status: 502,
      code: "identity_provider_unavailable",
    });
    await sendInvitation(MERCHANT, {}, form({ email: "p@example.com", role: "analyst" }));
    expect(cache.revalidatePath).not.toHaveBeenCalled();

    api.postInvitation.mockResolvedValue({ ok: false, status: 409, code: "already_invited" });
    await sendInvitation(MERCHANT, {}, form({ email: "p@example.com", role: "analyst" }));
    expect(cache.revalidatePath).toHaveBeenCalledWith("/team");
  });

  it("sends a signed-out person to sign in", async () => {
    api.postInvitation.mockRejectedValue(new api.UnauthorizedError("no session"));

    expect(
      await destination(() =>
        sendInvitation(MERCHANT, {}, form({ email: "p@example.com", role: "analyst" })),
      ),
    ).toBe("/login");
  });
});

describe("sendInvitation, for a person who is a member already", () => {
  it("says so instead of a generic failure", async () => {
    api.postInvitation.mockResolvedValue({ ok: false, status: 409, code: "already_a_member" });

    const state = await sendInvitation(
      MERCHANT,
      {},
      form({ email: "p@example.com", role: "analyst" }),
    );

    expect(state.error).toContain("member");
  });
});

describe("revokeInvitation", () => {
  it("takes the invitation back for the merchant in the session", async () => {
    const state = await revokeInvitation(MERCHANT, INVITATION, {});

    expect(state).toEqual({ done: true });
    expect(api.deleteInvitation).toHaveBeenCalledWith(MERCHANT, INVITATION);
    expect(cache.revalidatePath).toHaveBeenCalledWith("/team");
  });

  it("refuses an id that is not one, and a page of another merchant", async () => {
    expect((await revokeInvitation(MERCHANT, "nope", {})).error).toBeTruthy();
    expect(
      (await revokeInvitation("99999999-9999-4999-8999-999999999999", INVITATION, {})).error,
    ).toBeTruthy();
    expect(api.deleteInvitation).not.toHaveBeenCalled();
  });

  it("refreshes the page when the invitation is already gone", async () => {
    api.deleteInvitation.mockResolvedValue({ ok: false, status: 404, code: "not_found" });

    const state = await revokeInvitation(MERCHANT, INVITATION, {});

    expect(state.error).toMatch(/not found/);
    expect(cache.revalidatePath).toHaveBeenCalledWith("/team");
  });

  it("sends a person with no recent code to enter one", async () => {
    api.deleteInvitation.mockResolvedValue({ ok: false, status: 403, code: "step_up_required" });

    expect(await destination(() => revokeInvitation(MERCHANT, INVITATION, {}))).toBe(
      "/step-up?next=%2Fteam",
    );
  });
});

describe("answering an invitation as the invited person", () => {
  it("accepting goes on to the dashboard", async () => {
    expect(await destination(() => acceptInvitation(INVITATION, {}))).toBe("/payments");
    expect(api.answerInvitation).toHaveBeenCalledWith(INVITATION, "accept");
  });

  it("declining shows the list again", async () => {
    const state = await declineInvitation(INVITATION, {});

    expect(state).toEqual({ done: true });
    expect(api.answerInvitation).toHaveBeenCalledWith(INVITATION, "decline");
    expect(cache.revalidatePath).toHaveBeenCalledWith("/invitations");
  });

  it("a person who is a member already goes on to the dashboard, as after a second click", async () => {
    api.answerInvitation.mockResolvedValue({ ok: false, status: 409, code: "already_a_member" });

    expect(await destination(() => acceptInvitation(INVITATION, {}))).toBe("/payments");
  });

  it("a person who has not accepted the terms is sent to them", async () => {
    api.answerInvitation.mockResolvedValue({ ok: false, status: 403, code: "terms_not_accepted" });

    expect(await destination(() => acceptInvitation(INVITATION, {}))).toBe("/terms");
  });

  it("a person the API asks for a recent code is sent to enter one, and back to the invitations", async () => {
    api.answerInvitation.mockResolvedValue({ ok: false, status: 403, code: "step_up_required" });

    expect(await destination(() => acceptInvitation(INVITATION, {}))).toBe(
      "/step-up?next=%2Finvitations",
    );
  });

  it("an invitation that is no longer open refreshes the list and says so", async () => {
    api.answerInvitation.mockResolvedValue({ ok: false, status: 410, code: "invitation_closed" });

    const state = await acceptInvitation(INVITATION, {});

    expect(state.error).toMatch(/no longer open/);
    expect(cache.revalidatePath).toHaveBeenCalledWith("/invitations");
  });

  it("refuses an id that is not one without asking", async () => {
    expect((await acceptInvitation("nope", {})).error).toBeTruthy();
    expect(api.answerInvitation).not.toHaveBeenCalled();
  });

  it("sends a signed-out person to sign in", async () => {
    api.answerInvitation.mockRejectedValue(new api.UnauthorizedError("no session"));

    expect(await destination(() => acceptInvitation(INVITATION, {}))).toBe("/login");
  });
});
