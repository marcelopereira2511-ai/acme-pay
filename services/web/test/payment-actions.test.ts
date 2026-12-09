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
const PAYMENT = "44444444-4444-4444-8444-444444444444";
const KEY = "11111111-1111-4111-8111-111111111111";

const api = vi.hoisted(() => ({
  postPayment: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => api);
vi.mock("../lib/api/session", () => ({
  requireActive: async () => ({ merchant: { merchant_id: MERCHANT, role: "developer" } }),
}));

import { createPayment } from "../lib/payment-actions";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

const valid = { amount: "10.50", description: " Order 42 ", key: KEY };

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
  api.postPayment.mockResolvedValue({ ok: true, paymentId: PAYMENT });
});

describe("createPayment", () => {
  it("creates it for the merchant of the session, in minor units and euros, and shows it", async () => {
    const to = await destination(() => createPayment(MERCHANT, {}, form(valid)));

    expect(to).toBe(`/payments/${PAYMENT}`);
    expect(api.postPayment).toHaveBeenCalledWith(
      MERCHANT,
      { amountMinor: 1050, currency: "EUR", description: "Order 42" },
      KEY,
    );
    expect(cache.revalidatePath).toHaveBeenCalledWith("/payments");
  });

  it("takes the currency and the merchant from nowhere in the form", async () => {
    await destination(() =>
      createPayment(
        MERCHANT,
        {},
        form({ ...valid, currency: "USD", merchant_id: "someone-else", status: "paid" }),
      ),
    );

    const [merchant, body] = api.postPayment.mock.calls[0] ?? [];
    expect(merchant).toBe(MERCHANT);
    expect(body).toEqual({ amountMinor: 1050, currency: "EUR", description: "Order 42" });
  });

  it("will not act for a page that shows another merchant than the session's", async () => {
    const state = await createPayment("00000000-0000-4000-8000-0000000000ff", {}, form(valid));

    expect(state.error).toMatch(/different merchant/);
    expect(api.postPayment).not.toHaveBeenCalled();
  });

  it.each([
    ["not a number", "ten"],
    ["more decimals than euros have", "10.505"],
    ["below the least the API takes", "0.49"],
    ["zero", "0"],
    ["a negative", "-5"],
    ["over the limit", "1000000.01"],
  ])(
    "refuses an amount that is %s without asking the API, and marks the field",
    async (_l, amount) => {
      const state = await createPayment(MERCHANT, {}, form({ ...valid, amount }));

      expect(state.field).toBe("amount");
      expect(state.key).toBe(KEY);
      expect(api.postPayment).not.toHaveBeenCalled();
    },
  );

  it("says both limits when the amount is outside them", async () => {
    const state = await createPayment(MERCHANT, {}, form({ ...valid, amount: "2000000" }));

    expect(state.error).toMatch(/0\.50/);
    expect(state.error).toMatch(/1,000,000\.00/);
  });

  it("takes the least the API takes", async () => {
    await destination(() => createPayment(MERCHANT, {}, form({ ...valid, amount: "0.50" })));

    expect(api.postPayment.mock.calls[0]?.[1]).toMatchObject({ amountMinor: 50 });
  });

  it.each([
    ["empty", ""],
    ["with a line break", "a\nb"],
    ["too long", "x".repeat(256)],
  ])("refuses a description that is %s, and marks the field", async (_l, description) => {
    const state = await createPayment(MERCHANT, {}, form({ ...valid, description }));

    expect(state.field).toBe("description");
    expect(api.postPayment).not.toHaveBeenCalled();
  });

  it.each([
    ["no key", ""],
    ["a key that is too short", "abc"],
    ["a key with a space", `${KEY} x`],
  ])("refuses %s", async (_l, key) => {
    const state = await createPayment(MERCHANT, {}, form({ ...valid, key }));

    expect(state.error).toMatch(/could not be read/);
    expect(api.postPayment).not.toHaveBeenCalled();
  });

  it("sends an expired session to sign-in", async () => {
    api.postPayment.mockRejectedValue(new api.UnauthorizedError("no"));

    expect(await destination(() => createPayment(MERCHANT, {}, form(valid)))).toBe("/login");
  });

  describe("after a refusal, it says what the form must do with its key", () => {
    const refuse = (status: number, code: string) =>
      api.postPayment.mockResolvedValue({ ok: false, status, code });

    it("keeps the key and stays editable when nothing was created", async () => {
      refuse(403, "forbidden");

      const state = await createPayment(MERCHANT, {}, form(valid));

      expect(state).toMatchObject({ key: KEY, locked: false });
      expect(state.error).toMatch(/role/);
    });

    it("takes a new key when a payment was recorded under the old one and is over", async () => {
      refuse(422, "provider_rejected");

      const state = await createPayment(MERCHANT, {}, form(valid));

      expect(state.key).not.toBe(KEY);
      expect(state.key).toMatch(/^[0-9a-f-]{36}$/);
      expect(state.locked).toBe(false);
      expect(cache.revalidatePath).toHaveBeenCalledWith("/payments");
    });

    it("locks to the identical request when a payment may exist", async () => {
      refuse(503, "provider_unavailable");

      const state = await createPayment(MERCHANT, {}, form(valid));

      expect(state).toMatchObject({ key: KEY, locked: true });
    });

    it("stays locked when a later answer says nothing about the payment that may exist", async () => {
      const locked = { locked: true, key: KEY };

      refuse(429, "rate_limited");
      expect(await createPayment(MERCHANT, locked, form(valid))).toMatchObject({
        key: KEY,
        locked: true,
      });

      refuse(403, "terms_not_accepted");
      expect(await createPayment(MERCHANT, locked, form(valid))).toMatchObject({ locked: true });

      expect(
        await createPayment("00000000-0000-4000-8000-0000000000ff", locked, form(valid)),
      ).toMatchObject({ key: KEY, locked: true });

      expect(await createPayment(MERCHANT, locked, form({ ...valid, key: "" }))).toMatchObject({
        key: KEY,
        locked: true,
      });
    });

    it("unlocks, with a new key, once the payment under the old key is over", async () => {
      refuse(422, "provider_rejected");

      const state = await createPayment(MERCHANT, { locked: true, key: KEY }, form(valid));

      expect(state.locked).toBe(false);
      expect(state.key).not.toBe(KEY);
    });

    it("an answer that never came is the same: lock and resend", async () => {
      refuse(0, "network");

      const state = await createPayment(MERCHANT, {}, form(valid));

      expect(state).toMatchObject({ key: KEY, locked: true });
    });
  });
});
