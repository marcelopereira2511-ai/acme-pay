import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const navigation = vi.hoisted(() => ({
  redirect: vi.fn((to: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  }),
}));
vi.mock("next/navigation", () => navigation);
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock("next/cache", () => cache);

const MERCHANT = "00000000-0000-4000-8000-000000000001";
const api = vi.hoisted(() => ({
  postNotificationRead: vi.fn(),
  postNotificationsReadAll: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => api);
vi.mock("../lib/api/session", () => ({
  requireActive: async () => ({ merchant: { merchant_id: MERCHANT, role: "support" } }),
}));

import { markAllNotificationsRead, markNotificationRead } from "../lib/notification-actions";

beforeEach(() => {
  vi.clearAllMocks();
  api.postNotificationRead.mockResolvedValue({ ok: true });
  api.postNotificationsReadAll.mockResolvedValue({ ok: true });
});

describe("marking a notification read", () => {
  it("asks for the merchant of the session and refreshes every page, for the count on the navigation", async () => {
    expect(await markNotificationRead(MERCHANT, "104")).toEqual({ done: true });

    expect(api.postNotificationRead).toHaveBeenCalledWith(MERCHANT, "104");
    expect(cache.revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it("refuses a merchant the session has moved away from, before asking the API", async () => {
    const state = await markNotificationRead("99999999-9999-4999-8999-999999999999", "104");

    expect(state.error).toMatch(/different merchant/i);
    expect(api.postNotificationRead).not.toHaveBeenCalled();
  });

  it.each(["", "abc", "1; DROP TABLE", "99999999999999999999", "-1", "1.5"])(
    "asks the API nothing for the id %j",
    async (id) => {
      const state = await markNotificationRead(MERCHANT, id);

      expect(state.error).toBeDefined();
      expect(api.postNotificationRead).not.toHaveBeenCalled();
    },
  );

  it("a notification that is not found is a stale page: refreshed, and said", async () => {
    api.postNotificationRead.mockResolvedValue({ ok: false, status: 404, code: "not_found" });

    const state = await markNotificationRead(MERCHANT, "104");

    expect(state).toMatchObject({ stale: true });
    expect(state.error).toMatch(/not found/i);
    expect(cache.revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it("any other refusal is said in words written here, and the page is not refreshed", async () => {
    api.postNotificationRead.mockResolvedValue({ ok: false, status: 500, code: "<b>detail</b>" });

    const state = await markNotificationRead(MERCHANT, "104");

    expect(state.error).toMatch(/try again/i);
    expect(state.error).not.toContain("detail");
    expect(cache.revalidatePath).not.toHaveBeenCalled();
  });

  it("sends a refused session to sign in", async () => {
    api.postNotificationRead.mockRejectedValue(new api.UnauthorizedError());

    await expect(markNotificationRead(MERCHANT, "104")).rejects.toMatchObject({ to: "/login" });
  });
});

describe("marking every notification read", () => {
  it("asks for the merchant of the session and refreshes every page", async () => {
    expect(await markAllNotificationsRead(MERCHANT)).toEqual({ done: true });

    expect(api.postNotificationsReadAll).toHaveBeenCalledWith(MERCHANT);
    expect(cache.revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it("refuses a merchant the session has moved away from", async () => {
    const state = await markAllNotificationsRead("99999999-9999-4999-8999-999999999999");

    expect(state.error).toMatch(/different merchant/i);
    expect(api.postNotificationsReadAll).not.toHaveBeenCalled();
  });
});
