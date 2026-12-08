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

const api = vi.hoisted(() => ({
  postMerchant: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => api);

import { createMerchant } from "../lib/merchant-actions";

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
  api.postMerchant.mockResolvedValue({ ok: true });
});

describe("createMerchant", () => {
  it("makes the merchant with the trimmed name and goes on to the dashboard", async () => {
    const to = await destination(() => createMerchant({}, form({ name: "  Acme Coffee " })));

    expect(api.postMerchant).toHaveBeenCalledWith("Acme Coffee");
    expect(to).toBe("/payments");
  });

  it("sends nothing the form adds besides the name", async () => {
    await destination(() =>
      createMerchant({}, form({ name: "Acme", role: "admin", is_demo: "true" })),
    );

    expect(api.postMerchant).toHaveBeenCalledTimes(1);
    expect(api.postMerchant).toHaveBeenCalledWith("Acme");
  });

  it("answers a name it cannot use without asking the API", async () => {
    const state = await createMerchant({}, form({ name: "   " }));

    expect(state.error).toBeTruthy();
    expect(state.name).toBe("   ");
    expect(api.postMerchant).not.toHaveBeenCalled();
  });

  it("goes on when the person already has a merchant, as a double submit does", async () => {
    api.postMerchant.mockResolvedValue({ ok: false, status: 409, code: "already_a_member" });

    expect(await destination(() => createMerchant({}, form({ name: "Acme" })))).toBe("/payments");
  });

  it("sends a person who has not accepted the terms to the terms", async () => {
    api.postMerchant.mockResolvedValue({ ok: false, status: 403, code: "terms_not_accepted" });

    expect(await destination(() => createMerchant({}, form({ name: "Acme" })))).toBe("/terms");
  });

  it("sends a signed-out person to sign in", async () => {
    api.postMerchant.mockRejectedValue(new api.UnauthorizedError("no session"));

    expect(await destination(() => createMerchant({}, form({ name: "Acme" })))).toBe("/login");
  });

  it("tells the person in its own words when the API refuses", async () => {
    api.postMerchant.mockResolvedValue({ ok: false, status: 429, code: "rate_limited" });

    const state = await createMerchant({}, form({ name: "Acme" }));

    expect(state.error).toContain("Wait a minute");
    expect(state.name).toBe("Acme");
  });
});
