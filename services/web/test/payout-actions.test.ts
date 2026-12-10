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
const KEY = "11111111-1111-4111-8111-111111111111";

const api = vi.hoisted(() => ({
  postPayout: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => api);
vi.mock("../lib/api/session", () => ({
  requireActive: async () => ({ merchant: { merchant_id: MERCHANT, role: "owner" } }),
}));

import { createPayout } from "../lib/payout-actions";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

const valid = { amount: "10.50", key: KEY };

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
  api.postPayout.mockResolvedValue({ ok: true });
});

describe("createPayout", () => {
  it("pays out for the merchant of the session, in minor units, with the form's key, and refreshes the balance", async () => {
    const state = await createPayout(MERCHANT, {}, form(valid));

    expect(state).toEqual({ done: true });
    expect(api.postPayout).toHaveBeenCalledWith(MERCHANT, 1050, KEY);
    expect(cache.revalidatePath).toHaveBeenCalledWith("/balance");
  });

  it("takes the merchant and the currency from nowhere in the form", async () => {
    await createPayout(
      MERCHANT,
      {},
      form({ ...valid, currency: "USD", merchant_id: "someone-else" }),
    );

    expect(api.postPayout).toHaveBeenCalledWith(MERCHANT, 1050, KEY);
  });

  it("will not act for a page that shows another merchant than the session's", async () => {
    const state = await createPayout("00000000-0000-4000-8000-0000000000ff", {}, form(valid));

    expect(state.error).toMatch(/different merchant/);
    expect(api.postPayout).not.toHaveBeenCalled();
  });

  it.each(["ten", "0", "-5", "10.505", "1000000.01", ""])(
    "refuses an amount of %j without asking the API, and marks the field",
    async (amount) => {
      const state = await createPayout(MERCHANT, {}, form({ ...valid, amount }));

      expect(state.invalidAmount).toBe(true);
      expect(state.key).toBe(KEY);
      expect(api.postPayout).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["no key", ""],
    ["a key that is too short", "abc"],
    ["a key with a space", `${KEY} x`],
  ])("refuses %s", async (_label, key) => {
    const state = await createPayout(MERCHANT, {}, form({ ...valid, key }));

    expect(state.error).toMatch(/could not be read/);
    expect(api.postPayout).not.toHaveBeenCalled();
  });

  it("sends an expired session to sign-in", async () => {
    api.postPayout.mockRejectedValue(new api.UnauthorizedError("no"));

    expect(await destination(() => createPayout(MERCHANT, {}, form(valid)))).toBe("/login");
  });

  it("sends a missing second factor to the code screen and back to the balance", async () => {
    api.postPayout.mockResolvedValue({ ok: false, status: 403, code: "step_up_required" });

    const to = await destination(() => createPayout(MERCHANT, {}, form(valid)));

    expect(to).toMatch(/^\/step-up/);
    expect(decodeURIComponent(to ?? "")).toContain("/balance");
  });

  describe("after a refusal, it says what the form must do with its key", () => {
    const refuse = (status: number, code: string) =>
      api.postPayout.mockResolvedValue({ ok: false, status, code });

    it("keeps the key and stays editable when nothing was made, and marks the amount", async () => {
      refuse(422, "insufficient_balance");

      const state = await createPayout(MERCHANT, {}, form(valid));

      expect(state).toMatchObject({ key: KEY, locked: false, invalidAmount: true });
      expect(state.error).toMatch(/balance/);
      expect(cache.revalidatePath).not.toHaveBeenCalled();
    });

    it("takes a new key when the old one is spent", async () => {
      refuse(422, "idempotency_key_reused");

      const state = await createPayout(MERCHANT, {}, form(valid));

      expect(state.key).not.toBe(KEY);
      expect(state.key).toMatch(/^[0-9a-f-]{36}$/);
      expect(state.locked).toBe(false);
      expect(cache.revalidatePath).toHaveBeenCalledWith("/balance");
    });

    it("locks to the identical request when a payout may exist", async () => {
      refuse(0, "network");

      const state = await createPayout(MERCHANT, {}, form(valid));

      expect(state).toMatchObject({ key: KEY, locked: true });
      expect(cache.revalidatePath).toHaveBeenCalledWith("/balance");
    });

    it("stays locked when a later answer says nothing about the payout that may exist", async () => {
      const locked = { locked: true, key: KEY };

      refuse(429, "rate_limited");
      expect(await createPayout(MERCHANT, locked, form(valid))).toMatchObject({
        key: KEY,
        locked: true,
      });

      expect(
        await createPayout("00000000-0000-4000-8000-0000000000ff", locked, form(valid)),
      ).toMatchObject({ key: KEY, locked: true });

      expect(await createPayout(MERCHANT, locked, form({ ...valid, key: "" }))).toMatchObject({
        key: KEY,
        locked: true,
      });

      expect(await createPayout(MERCHANT, locked, form({ ...valid, amount: "x" }))).toMatchObject({
        key: KEY,
        locked: true,
      });
    });

    it("never shows what the API said", async () => {
      api.postPayout.mockResolvedValue({
        ok: false,
        status: 500,
        code: "<script>alert(1)</script>",
      });

      const state = await createPayout(MERCHANT, {}, form(valid));

      expect(state.error).toMatch(/could not be confirmed/);
      expect(state.error).not.toMatch(/script/);
    });
  });
});
