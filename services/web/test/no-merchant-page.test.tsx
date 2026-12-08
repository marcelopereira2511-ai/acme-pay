// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: "a" }));
vi.mock("../lib/actions", () => ({ signOut: vi.fn() }));
vi.mock("../lib/merchant-actions", () => ({ createMerchant: vi.fn() }));

const navigation = vi.hoisted(() => ({
  redirect: vi.fn((to: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  }),
}));
vi.mock("next/navigation", () => navigation);

const session = vi.hoisted(() => ({ requireSession: vi.fn() }));
vi.mock("../lib/api/session", () => session);
const client = vi.hoisted(() => ({
  listMyInvitations: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => client);

import NoMerchantPage from "../app/no-merchant/page";

function me(overrides: { memberships?: unknown[]; accepted?: boolean }) {
  return {
    user_id: "u",
    memberships: overrides.memberships ?? [],
    terms: { current_version: "1", accepted: overrides.accepted ?? true },
  };
}

async function destination(): Promise<string | undefined> {
  try {
    await NoMerchantPage();
  } catch (error) {
    return (error as { to?: string }).to;
  }
  return undefined;
}

beforeEach(() => {
  vi.clearAllMocks();
  client.listMyInvitations.mockResolvedValue([]);
});
afterEach(cleanup);

describe("the no-merchant page", () => {
  it("offers to create a merchant to an account with none and with the terms accepted", async () => {
    session.requireSession.mockResolvedValue(me({}));

    render(await NoMerchantPage());

    expect(screen.getByRole("heading", { name: "Create your merchant" })).toBeTruthy();
    expect(screen.getByLabelText("Merchant name")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  });

  it("says nothing of invitations when there are none", async () => {
    session.requireSession.mockResolvedValue(me({}));

    render(await NoMerchantPage());

    expect(screen.queryByText(/pending invitation/)).toBeNull();
  });

  it("points an invited person to their invitations, before the form that makes a merchant of their own", async () => {
    session.requireSession.mockResolvedValue(me({}));
    client.listMyInvitations.mockResolvedValue([{ id: "a" }, { id: "b" }]);

    render(await NoMerchantPage());

    expect(screen.getByText(/2 pending invitations/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "See them" }).getAttribute("href")).toBe(
      "/invitations",
    );
  });

  it("still shows the form when the invitations cannot be read, and says it could not look", async () => {
    session.requireSession.mockResolvedValue(me({}));
    client.listMyInvitations.mockRejectedValue(new Error("api down"));

    render(await NoMerchantPage());

    expect(screen.getByLabelText("Merchant name")).toBeTruthy();
    expect(screen.getByText(/could not check for invitations/)).toBeTruthy();
  });

  it("does not hide a session that ran out behind an empty list", async () => {
    session.requireSession.mockResolvedValue(me({}));
    client.listMyInvitations.mockRejectedValue(new client.UnauthorizedError("no session"));

    await expect(NoMerchantPage()).rejects.toBeInstanceOf(client.UnauthorizedError);
  });

  it("asks for the terms first, as the API will not make a merchant before them", async () => {
    session.requireSession.mockResolvedValue(me({ accepted: false }));

    expect(await destination()).toBe("/terms");
  });

  it("sends an account that already belongs to a merchant on to the dashboard", async () => {
    session.requireSession.mockResolvedValue(me({ memberships: [{ merchant_id: "m" }] }));

    expect(await destination()).toBe("/payments");
  });
});
