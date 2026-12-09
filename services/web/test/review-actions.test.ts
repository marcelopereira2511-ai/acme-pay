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
const PAYMENT = "11111111-1111-4111-8111-111111111111";

const api = vi.hoisted(() => ({
  postReviewAcknowledge: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => api);
vi.mock("../lib/api/session", () => ({
  requireActive: async () => ({ merchant: { merchant_id: MERCHANT, role: "owner" } }),
}));

import { acknowledgeReview } from "../lib/review-actions";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.postReviewAcknowledge.mockResolvedValue({ ok: true });
});

describe("acknowledgeReview", () => {
  it("acknowledges for the merchant in the session, with the trimmed note, and asks the page to show it", async () => {
    const state = await acknowledgeReview(
      MERCHANT,
      PAYMENT,
      form({ note: "  Refunded by hand.  " }),
    );

    expect(state).toEqual({ done: true });
    expect(api.postReviewAcknowledge).toHaveBeenCalledWith(MERCHANT, PAYMENT, "Refunded by hand.");
    expect(cache.revalidatePath).toHaveBeenCalledWith("/reviews");
  });

  it("refuses to act for a merchant the session has moved away from, before asking the API", async () => {
    const state = await acknowledgeReview(
      "99999999-9999-4999-8999-999999999999",
      PAYMENT,
      form({ note: "x" }),
    );

    expect(state.error).toMatch(/different merchant/i);
    expect(api.postReviewAcknowledge).not.toHaveBeenCalled();
  });

  it.each([
    ["a payment id that is not an id", "not-an-id", "x"],
    ["no note", PAYMENT, ""],
    ["a note of spaces", PAYMENT, "   "],
    ["a note over 500 characters", PAYMENT, "x".repeat(501)],
    ["a note with a line break", PAYMENT, "one\ntwo"],
    ["a note with a hidden character", PAYMENT, "one\u200Btwo"],
  ])("refuses %s before it asks the API anything", async (_label, paymentId, note) => {
    const state = await acknowledgeReview(MERCHANT, paymentId, form({ note }));

    expect(state.error).toBeDefined();
    expect(api.postReviewAcknowledge).not.toHaveBeenCalled();
  });

  it.each([
    [409, "already_acknowledged", /already/i],
    [404, "not_found", /not found/i],
    [403, "forbidden", /not allowed/i],
  ])(
    "shows what is there now when the page was out of date (%s)",
    async (status, code, message) => {
      api.postReviewAcknowledge.mockResolvedValue({ ok: false, status, code });

      const state = await acknowledgeReview(MERCHANT, PAYMENT, form({ note: "x" }));

      expect(state.error).toMatch(message);
      expect(state.stale).toBe(true);
      expect(cache.revalidatePath).toHaveBeenCalledWith("/reviews");
    },
  );

  it.each([
    [429, "rate_limited"],
    [500, "internal_error"],
    [0, "network"],
  ])(
    "leaves the page alone when the failure says nothing about what it shows (%s)",
    async (status, code) => {
      api.postReviewAcknowledge.mockResolvedValue({ ok: false, status, code });

      const state = await acknowledgeReview(MERCHANT, PAYMENT, form({ note: "x" }));

      expect(state.error).toBeDefined();
      expect(state.stale).toBeUndefined();
      expect(cache.revalidatePath).not.toHaveBeenCalled();
    },
  );

  it("sends a missing or stale second factor to the code screen and back to the queue", async () => {
    api.postReviewAcknowledge.mockResolvedValue({
      ok: false,
      status: 403,
      code: "step_up_required",
    });

    await expect(acknowledgeReview(MERCHANT, PAYMENT, form({ note: "x" }))).rejects.toMatchObject({
      to: expect.stringContaining("/step-up"),
    });
    expect(navigation.redirect.mock.calls[0]?.[0]).toContain(encodeURIComponent("/reviews"));
  });

  it("sends a lost session to the sign-in, and does not swallow the redirect", async () => {
    api.postReviewAcknowledge.mockRejectedValue(new api.UnauthorizedError());

    await expect(acknowledgeReview(MERCHANT, PAYMENT, form({ note: "x" }))).rejects.toMatchObject({
      to: "/login",
    });
  });
});
