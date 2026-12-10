// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
const navigation = vi.hoisted(() => ({
  notFound: vi.fn((): never => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("next/navigation", () => navigation);

const MERCHANT = "00000000-0000-4000-8000-000000000001";
const session = vi.hoisted(() => ({ role: "owner" }));
vi.mock("../lib/api/session", () => ({
  requireActive: async () => ({ merchant: { merchant_id: MERCHANT, role: session.role } }),
}));
const api = vi.hoisted(() => ({
  getBalance: vi.fn(),
  listPayouts: vi.fn(),
  listDisputes: vi.fn(),
}));
vi.mock("../lib/api/client", () => api);
// The dialog is a client component with its own tests; here only whether the page offers it.
vi.mock("../app/(app)/balance/payout-dialog", () => ({
  PayoutDialog: () => <button type="button">Pay out</button>,
}));

import BalancePage from "../app/(app)/balance/page";
import DisputesPage from "../app/(app)/disputes/page";

const BALANCE = {
  currency: "EUR",
  available_minor: 1000,
  captured_minor: 1500,
  refunded_minor: 200,
  disputed_minor: 200,
  paid_out_minor: 100,
};
const PAYOUT = {
  id: "c1a7d3e0-6b52-4e8a-9d14-7f0b2a5c8e11",
  amount_minor: 100,
  currency: "EUR",
  created_at: "2026-12-10T10:00:00.000Z",
};
const DISPUTE = {
  id: "e3c9f5a2-8d74-4a0c-9f36-9b2d4c7e0a33",
  payment_id: "5b1c0d2e-7a41-4c3b-9f10-2d6e8a4b7c01",
  provider_dispute_id: "dp_1",
  amount_minor: 5000,
  currency: "EUR",
  reason: "fraudulent",
  status: "needs_response",
  evidence_due_by: null,
  created_at: "2026-12-10T10:00:00.000Z",
  updated_at: "2026-12-10T10:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  session.role = "owner";
  api.getBalance.mockResolvedValue(BALANCE);
  api.listPayouts.mockResolvedValue({ data: [PAYOUT], nextCursor: null });
  api.listDisputes.mockResolvedValue({ data: [DISPUTE], nextCursor: null });
});
afterEach(cleanup);

async function renderBalance(params: Record<string, string | string[] | undefined> = {}) {
  render(await BalancePage({ searchParams: Promise.resolve(params) }));
}
async function renderDisputes(params: Record<string, string | string[] | undefined> = {}) {
  render(await DisputesPage({ searchParams: Promise.resolve(params) }));
}

describe("the balance page", () => {
  it.each(["owner", "admin"])(
    "shows %s the balance, the payouts and the button to pay out",
    async (role) => {
      session.role = role;

      await renderBalance();

      expect(screen.getByRole("heading", { name: "Balance" })).toBeDefined();
      expect(screen.getByLabelText("Balance")).toBeDefined();
      expect(screen.getByRole("table", { name: "Payouts" })).toBeDefined();
      expect(screen.getByRole("button", { name: "Pay out" })).toBeDefined();
    },
  );

  it("shows an analyst the balance without the button", async () => {
    session.role = "analyst";

    await renderBalance();

    expect(screen.getByLabelText("Balance")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Pay out" })).toBeNull();
  });

  it.each(["developer", "support"])(
    "is not found for %s, and asks the API for nothing",
    async (role) => {
      session.role = role;

      await expect(renderBalance()).rejects.toThrow("NEXT_NOT_FOUND");
      expect(api.getBalance).not.toHaveBeenCalled();
      expect(api.listPayouts).not.toHaveBeenCalled();
    },
  );

  it("says there are no payouts yet, and offers an older page only when there is one", async () => {
    api.listPayouts.mockResolvedValue({ data: [], nextCursor: null });

    await renderBalance();

    expect(screen.getByText("No payouts yet")).toBeDefined();
    expect(screen.queryByRole("link", { name: "Load older" })).toBeNull();
  });

  it("links to the next page with its cursor, encoded, and reads the page it is asked for", async () => {
    api.listPayouts.mockResolvedValue({ data: [PAYOUT], nextCursor: "a b&c" });

    await renderBalance({ cursor: "prev" });

    expect(api.listPayouts).toHaveBeenCalledWith(MERCHANT, "prev");
    expect(screen.getByRole("link", { name: "Load older" }).getAttribute("href")).toBe(
      "/balance?cursor=a%20b%26c",
    );
  });

  it("takes a cursor that is not one value for the first page", async () => {
    await renderBalance({ cursor: ["a", "b"] });

    expect(api.listPayouts).toHaveBeenCalledWith(MERCHANT, undefined);
  });
});

describe("the disputes page", () => {
  it.each(["owner", "admin", "analyst", "support"])("shows %s the disputes", async (role) => {
    session.role = role;

    await renderDisputes();

    expect(screen.getByRole("table", { name: "Disputes" })).toBeDefined();
  });

  it("is not found for a developer", async () => {
    session.role = "developer";

    await expect(renderDisputes()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(api.listDisputes).not.toHaveBeenCalled();
  });

  it("says there are none, and pages with the cursor", async () => {
    api.listDisputes.mockResolvedValue({ data: [], nextCursor: null });
    await renderDisputes();
    expect(screen.getByText("No disputes")).toBeDefined();
    cleanup();

    api.listDisputes.mockResolvedValue({ data: [DISPUTE], nextCursor: "n1" });
    await renderDisputes({ cursor: "c0" });

    expect(api.listDisputes).toHaveBeenLastCalledWith(MERCHANT, "c0");
    expect(screen.getByRole("link", { name: "Load older" }).getAttribute("href")).toBe(
      "/disputes?cursor=n1",
    );
  });
});
