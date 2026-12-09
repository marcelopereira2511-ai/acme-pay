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

const api = vi.hoisted(() => ({
  postWebhookRetry: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => api);
vi.mock("../lib/api/session", () => ({
  requireActive: async () => ({ merchant: { merchant_id: MERCHANT, role: "owner" } }),
}));

import { retryWebhook } from "../lib/webhook-actions";

beforeEach(() => {
  vi.clearAllMocks();
  api.postWebhookRetry.mockResolvedValue({ ok: true });
});

describe("retryWebhook", () => {
  it("sends the event back for the merchant in the session and asks the page to show it", async () => {
    const state = await retryWebhook(MERCHANT, "42", {});

    expect(state).toEqual({ done: true });
    expect(api.postWebhookRetry).toHaveBeenCalledWith(MERCHANT, "42");
    expect(cache.revalidatePath).toHaveBeenCalledWith("/inbox");
  });

  it("refuses to act for a merchant the session has moved away from, before asking the API", async () => {
    const state = await retryWebhook("99999999-9999-4999-8999-999999999999", "42", {});

    expect(state.error).toMatch(/different merchant/i);
    expect(api.postWebhookRetry).not.toHaveBeenCalled();
  });

  it.each([
    ["letters", "abc"],
    ["a path", "../x"],
    ["nothing", ""],
    ["a sign", "-1"],
    ["a number too long to be an id", "12345678901234567890"],
  ])("refuses an id made of %s before it asks the API anything", async (_label, id) => {
    const state = await retryWebhook(MERCHANT, id, {});

    expect(state.error).toMatch(/could not be read/i);
    expect(api.postWebhookRetry).not.toHaveBeenCalled();
  });

  it.each([
    [409, "not_failed", /not failed|no longer failed/i],
    [404, "not_found", /not found/i],
    [403, "forbidden", /not allowed/i],
  ])(
    "shows what is there now when the page was out of date (%s)",
    async (status, code, message) => {
      api.postWebhookRetry.mockResolvedValue({ ok: false, status, code });

      const state = await retryWebhook(MERCHANT, "42", {});

      expect(state.error).toMatch(message);
      expect(cache.revalidatePath).toHaveBeenCalledWith("/inbox");
    },
  );

  it.each([
    [429, "rate_limited"],
    [500, "internal_error"],
    [0, "network"],
  ])(
    "leaves the page alone when the failure says nothing about what it shows (%s)",
    async (status, code) => {
      api.postWebhookRetry.mockResolvedValue({ ok: false, status, code });

      const state = await retryWebhook(MERCHANT, "42", {});

      expect(state.error).toBeDefined();
      expect(cache.revalidatePath).not.toHaveBeenCalled();
    },
  );

  it("sends a lost session to the sign-in, and does not swallow the redirect", async () => {
    api.postWebhookRetry.mockRejectedValue(new api.UnauthorizedError());

    await expect(retryWebhook(MERCHANT, "42", {})).rejects.toMatchObject({ to: "/login" });
  });

  it("lets any other error through: it is a bug, not a message", async () => {
    api.postWebhookRetry.mockRejectedValue(new Error("boom"));

    await expect(retryWebhook(MERCHANT, "42", {})).rejects.toThrow("boom");
  });
});
