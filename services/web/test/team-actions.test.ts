import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// next/navigation's redirect() works by throwing; the mock throws the same shape, so a
// catch that swallowed it would show here.
const navigation = vi.hoisted(() => ({
  redirect: vi.fn((to: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), {
      digest: `NEXT_REDIRECT;replace;${to};307;`,
      to,
    });
  }),
}));
vi.mock("next/navigation", () => navigation);
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock("next/cache", () => cache);

const MERCHANT = "00000000-0000-4000-8000-000000000001";
const MEMBER = "11111111-1111-4111-8111-111111111111";

const api = vi.hoisted(() => ({
  patchTeamRole: vi.fn(),
  deleteTeamMember: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => api);
vi.mock("../lib/api/session", () => ({
  requireActive: async () => ({ merchant: { merchant_id: MERCHANT, role: "owner" } }),
}));

import { changeMemberRole, removeMember } from "../lib/team-actions";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.patchTeamRole.mockResolvedValue({ ok: true });
  api.deleteTeamMember.mockResolvedValue({ ok: true });
});

describe("changeMemberRole", () => {
  it("changes the role for the merchant in the session, and asks the page to show it", async () => {
    const state = await changeMemberRole(MERCHANT, MEMBER, {}, form({ role: "support" }));

    expect(state).toEqual({ done: true });
    expect(api.patchTeamRole).toHaveBeenCalledWith(MERCHANT, MEMBER, "support");
    expect(cache.revalidatePath).toHaveBeenCalledWith("/team");
  });

  it("takes the merchant from the session, never from the form", async () => {
    await changeMemberRole(
      MERCHANT,
      MEMBER,
      {},
      form({ role: "support", merchant_id: "99999999-9999-4999-8999-999999999999" }),
    );

    expect(api.patchTeamRole).toHaveBeenCalledWith(MERCHANT, MEMBER, "support");
  });

  it.each([
    ["a member id that is not an id", "not-an-id", "support"],
    ["a role that does not exist", MEMBER, "superuser"],
    ["no role", MEMBER, ""],
  ])("refuses %s before it asks the API anything", async (_label, userId, role) => {
    const state = await changeMemberRole(MERCHANT, userId, {}, form({ role }));

    expect(state.error).toMatch(/could not be read/i);
    expect(api.patchTeamRole).not.toHaveBeenCalled();
  });

  it("sends a missing second factor to the code screen and back to the team page", async () => {
    api.patchTeamRole.mockResolvedValue({ ok: false, status: 403, code: "step_up_required" });

    await expect(
      changeMemberRole(MERCHANT, MEMBER, {}, form({ role: "support" })),
    ).rejects.toMatchObject({
      to: "/step-up?next=%2Fteam",
    });
    expect(cache.revalidatePath).not.toHaveBeenCalled();
  });

  it("says what went wrong in its own words", async () => {
    api.patchTeamRole.mockResolvedValue({ ok: false, status: 403, code: "forbidden" });

    const state = await changeMemberRole(MERCHANT, MEMBER, {}, form({ role: "owner" }));

    expect(state.error).toMatch(/not allowed/i);
    expect(state.done).toBeUndefined();
  });

  it("refreshes the page when the refusal means what it offered is out of date", async () => {
    api.patchTeamRole.mockResolvedValue({ ok: false, status: 403, code: "forbidden" });

    await changeMemberRole(MERCHANT, MEMBER, {}, form({ role: "owner" }));

    expect(cache.revalidatePath).toHaveBeenCalledWith("/team");
  });

  it("does not refresh it for a failure that says nothing about the list", async () => {
    api.patchTeamRole.mockResolvedValue({ ok: false, status: 500, code: "internal_error" });

    await changeMemberRole(MERCHANT, MEMBER, {}, form({ role: "support" }));

    expect(cache.revalidatePath).not.toHaveBeenCalled();
  });

  it("sends a session that is gone to sign-in, and does not swallow the redirect", async () => {
    api.patchTeamRole.mockRejectedValue(new api.UnauthorizedError("no session"));

    await expect(
      changeMemberRole(MERCHANT, MEMBER, {}, form({ role: "support" })),
    ).rejects.toMatchObject({
      to: "/login",
    });
  });

  it("lets any other failure of the API's own client through, as an error", async () => {
    api.patchTeamRole.mockRejectedValue(new Error("boom"));

    await expect(changeMemberRole(MERCHANT, MEMBER, {}, form({ role: "support" }))).rejects.toThrow(
      "boom",
    );
  });
});

describe("a page that shows another merchant than the session's", () => {
  const OTHER = "99999999-9999-4999-8999-999999999999";

  it("changes nothing, and says to reload, when the role of a member is changed from it", async () => {
    const state = await changeMemberRole(OTHER, MEMBER, {}, form({ role: "support" }));

    expect(state.error).toMatch(/different merchant/i);
    expect(api.patchTeamRole).not.toHaveBeenCalled();
  });

  it("removes nobody, and says to reload, when a member is removed from it", async () => {
    const state = await removeMember(OTHER, MEMBER, {});

    expect(state.error).toMatch(/different merchant/i);
    expect(api.deleteTeamMember).not.toHaveBeenCalled();
  });

  it("refuses an id of a merchant that is not one", async () => {
    const state = await removeMember("not-an-id", MEMBER, {});

    expect(state.error).toMatch(/could not be read/i);
    expect(api.deleteTeamMember).not.toHaveBeenCalled();
  });
});

describe("removeMember", () => {
  it("removes the member from the merchant in the session, and asks the page to show it", async () => {
    const state = await removeMember(MERCHANT, MEMBER, {});

    expect(state).toEqual({ done: true });
    expect(api.deleteTeamMember).toHaveBeenCalledWith(MERCHANT, MEMBER);
    expect(cache.revalidatePath).toHaveBeenCalledWith("/team");
  });

  it("refuses an id that is not one, before it asks the API anything", async () => {
    const state = await removeMember(MERCHANT, "not-an-id", {});

    expect(state.error).toMatch(/could not be read/i);
    expect(api.deleteTeamMember).not.toHaveBeenCalled();
  });

  it("sends a missing second factor to the code screen and back to the team page", async () => {
    api.deleteTeamMember.mockResolvedValue({ ok: false, status: 403, code: "step_up_required" });

    await expect(removeMember(MERCHANT, MEMBER, {})).rejects.toMatchObject({
      to: "/step-up?next=%2Fteam",
    });
  });

  it("says what went wrong in its own words, and still refreshes a list that may have moved on", async () => {
    api.deleteTeamMember.mockResolvedValue({ ok: false, status: 404, code: "not_found" });

    const state = await removeMember(MERCHANT, MEMBER, {});

    expect(state.error).toMatch(/not found/i);
    expect(cache.revalidatePath).toHaveBeenCalledWith("/team");
  });

  it("sends a session that is gone to sign-in", async () => {
    api.deleteTeamMember.mockRejectedValue(new api.UnauthorizedError("no session"));

    await expect(removeMember(MERCHANT, MEMBER, {})).rejects.toMatchObject({
      to: "/login",
    });
  });
});
