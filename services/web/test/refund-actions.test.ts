import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// next/navigation's redirect() works by throwing an error that carries a digest;
// the mock throws the same shape, so a catch that swallowed it would show here.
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
const OTHER_MERCHANT = "99999999-9999-4999-8999-999999999999";
const PAYMENT = "11111111-1111-4111-8111-111111111111";
const KEY = "22222222-2222-4222-8222-222222222222";

const api = vi.hoisted(() => ({
  postRefund: vi.fn(),
  getPaymentDetail: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => api);
vi.mock("../lib/api/session", () => ({
  requireActive: async () => ({ merchant: { merchant_id: MERCHANT, role: "owner" } }),
}));

import { refundPayment } from "../lib/refund-actions";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

const valid = { amount: "10.50", reason: "requested_by_customer", key: KEY };

async function submit(fields: Record<string, string> = valid) {
  return refundPayment(PAYMENT, {}, form(fields));
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getPaymentDetail.mockResolvedValue({ id: PAYMENT, currency: "EUR", status: "paid" });
  api.postRefund.mockResolvedValue({ ok: true });
});

describe("refundPayment", () => {
  it("refunds the amount typed, as whole minor units, for the merchant in the session", async () => {
    const state = await submit();

    expect(state).toEqual({ done: true });
    expect(api.postRefund).toHaveBeenCalledWith(
      MERCHANT,
      PAYMENT,
      { amountMinor: 1050, reason: "requested_by_customer" },
      KEY,
    );
  });

  it("asks the page to show the new refund", async () => {
    await submit();

    expect(cache.revalidatePath).toHaveBeenCalledWith(`/payments/${PAYMENT}`);
  });

  it("never takes the merchant from the form", async () => {
    await submit({ ...valid, merchant_id: OTHER_MERCHANT, merchantId: OTHER_MERCHANT });

    expect(api.postRefund.mock.calls[0]?.[0]).toBe(MERCHANT);
  });

  it("reads the amount in the payment's own currency", async () => {
    api.getPaymentDetail.mockResolvedValue({ id: PAYMENT, currency: "JPY", status: "paid" });

    await submit({ ...valid, amount: "500" });

    expect(api.postRefund.mock.calls[0]?.[2]).toMatchObject({ amountMinor: 500 });
  });

  it("sends no reason when none is chosen", async () => {
    await submit({ amount: "5", reason: "", key: KEY });

    expect(api.postRefund.mock.calls[0]?.[2]).toEqual({ amountMinor: 500, reason: undefined });
  });

  describe("a request that cannot be made", () => {
    it.each(["", "0", "-1", "abc", "1,000.00", "10.505", "1e3"])(
      "refuses the amount %j without calling the API, and marks the field",
      async (amount) => {
        const state = await submit({ ...valid, amount });

        expect(state).toMatchObject({ invalidAmount: true, key: KEY });
        expect(state.error).toMatch(/amount/i);
        expect(api.postRefund).not.toHaveBeenCalled();
      },
    );

    it("refuses a reason that is not one of the three", async () => {
      const state = await submit({ ...valid, reason: "because" });

      expect(state.error).toBeDefined();
      expect(api.postRefund).not.toHaveBeenCalled();
    });

    it.each(["", "short", "has space in it", "x".repeat(300)])(
      "refuses the form key %j, so a request cannot be sent without one",
      async (key) => {
        const state = await submit({ ...valid, key });

        expect(state.error).toBeDefined();
        expect(api.postRefund).not.toHaveBeenCalled();
      },
    );

    it("says so when the payment is not there", async () => {
      api.getPaymentDetail.mockResolvedValue(undefined);

      const state = await submit();

      expect(state.error).toMatch(/not found/i);
      expect(api.postRefund).not.toHaveBeenCalled();
    });

    it("refuses a payment id that is not a uuid", async () => {
      const state = await refundPayment("../../etc", {}, form(valid));

      expect(state.error).toMatch(/not found/i);
      expect(api.getPaymentDetail).not.toHaveBeenCalled();
      expect(api.postRefund).not.toHaveBeenCalled();
    });
  });

  describe("when the API says no", () => {
    it("sends a person with no recent second factor to the code screen and back here", async () => {
      api.postRefund.mockResolvedValue({ ok: false, status: 403, code: "step_up_required" });

      await expect(submit()).rejects.toMatchObject({
        to: `/step-up?next=${encodeURIComponent(`/payments/${PAYMENT}`)}`,
      });
    });

    it.each([
      [403, "forbidden", /role/i],
      [422, "refund_exceeds_payment", /left/i],
      [429, "rate_limited", /too many/i],
    ])(
      "nothing was created for %i %s: same key, still editable, no refresh",
      async (status, code, expected) => {
        api.postRefund.mockResolvedValue({ ok: false, status, code });

        const state = await submit();

        expect(state.error).toMatch(expected);
        expect(state.key).toBe(KEY);
        expect(state.locked).toBe(false);
        expect(cache.revalidatePath).not.toHaveBeenCalled();
      },
    );

    it("marks the amount when the message is about the amount", async () => {
      api.postRefund.mockResolvedValue({ ok: false, status: 422, code: "refund_exceeds_payment" });

      const state = await submit();

      expect(state.invalidAmount).toBe(true);
    });

    it("a refusal by the provider spends the key: the next attempt gets a new one", async () => {
      api.postRefund.mockResolvedValue({ ok: false, status: 422, code: "provider_rejected" });

      const state = await submit();

      expect(state.error).toMatch(/refused/i);
      expect(state.key).toBeDefined();
      expect(state.key).not.toBe(KEY);
      expect(state.locked).toBe(false);
      expect(cache.revalidatePath).toHaveBeenCalledWith(`/payments/${PAYMENT}`);
    });

    it.each([
      [503, "provider_unavailable"],
      [0, "network"],
      [0, "unconfirmed"],
      [500, "internal_error"],
    ])(
      "%i %s may have made a refund: locked to the identical request, same key",
      async (status, code) => {
        api.postRefund.mockResolvedValue({ ok: false, status, code });

        const state = await submit();

        expect(state.locked).toBe(true);
        expect(state.key).toBe(KEY);
        expect(cache.revalidatePath).toHaveBeenCalledWith(`/payments/${PAYMENT}`);
      },
    );

    it("says only what we wrote when the code is one we do not know", async () => {
      api.postRefund.mockResolvedValue({
        ok: false,
        status: 500,
        code: "<script>alert(1)</script>",
      });

      const state = await submit();

      expect(state.error).not.toMatch(/script|alert/i);
      expect(state.error).toMatch(/could not be confirmed/i);
    });

    it("does not claim success, or refresh the page, when the API did not say so", async () => {
      api.postRefund.mockResolvedValue({ ok: false, status: 0, code: "network" });

      const state = await submit();

      expect(state.done).toBeUndefined();
    });
  });

  describe("when something goes wrong around the request", () => {
    it("sends an expired session back to sign-in", async () => {
      api.postRefund.mockRejectedValue(new api.UnauthorizedError("api rejected the token"));

      await expect(submit()).rejects.toMatchObject({ to: "/login" });
    });

    it("sends an expired session back to sign-in when it is the payment lookup that notices", async () => {
      api.getPaymentDetail.mockRejectedValue(new api.UnauthorizedError("api rejected the token"));

      await expect(submit()).rejects.toMatchObject({ to: "/login" });
      expect(api.postRefund).not.toHaveBeenCalled();
    });

    it("lets any other error through, so nothing is hidden behind a message", async () => {
      api.postRefund.mockRejectedValue(new Error("the database is on fire"));

      await expect(submit()).rejects.toThrow("the database is on fire");
    });
  });
});
