// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { BalanceFigures } from "../app/(app)/balance/balance-figures";
import { PayoutsTable } from "../app/(app)/balance/payouts-table";
import { DisputesTable } from "../app/(app)/disputes/disputes-table";
import type { Balance, Dispute, Payout } from "../lib/api/types";
import { disputeTone } from "../lib/format";

afterEach(cleanup);

const balance: Balance = {
  currency: "EUR",
  available_minor: 36450,
  captured_minor: 52000,
  refunded_minor: 4550,
  disputed_minor: 5000,
  paid_out_minor: 6000,
};

describe("BalanceFigures", () => {
  it("shows each figure in euros, labelled", () => {
    render(<BalanceFigures balance={balance} />);

    const figures = within(screen.getByLabelText("Balance"));
    expect(figures.getByText("Available").nextSibling?.textContent).toMatch(/364\.50/);
    expect(figures.getByText("Captured").nextSibling?.textContent).toMatch(/520\.00/);
    expect(figures.getByText("Refunded").nextSibling?.textContent).toMatch(/45\.50/);
    expect(figures.getByText("Taken by disputes").nextSibling?.textContent).toMatch(/50\.00/);
    expect(figures.getByText("Paid out").nextSibling?.textContent).toMatch(/60\.00/);
  });

  it("says nothing of a negative balance when it is not one", () => {
    render(<BalanceFigures balance={balance} />);

    expect(screen.queryByText(/below zero/i)).toBeNull();
  });

  it("says in words, not only in colour, that a balance is below zero", () => {
    render(<BalanceFigures balance={{ ...balance, available_minor: -1500 }} />);

    expect(screen.getByText(/\(below zero\)/)).toBeDefined();
    expect(screen.getByText(/Payouts are refused until it is above zero again/)).toBeDefined();
  });
});

describe("PayoutsTable", () => {
  const payouts: Payout[] = [
    {
      id: "c1a7d3e0-6b52-4e8a-9d14-7f0b2a5c8e11",
      amount_minor: 4000,
      currency: "EUR",
      created_at: "2026-12-10T10:00:00.000Z",
    },
  ];

  it("lists each payout with a short id, its amount and when it was made", () => {
    render(<PayoutsTable payouts={payouts} />);

    const table = within(screen.getByRole("table", { name: "Payouts" }));
    expect(table.getByText("c1a7d3e0")).toBeDefined();
    expect(table.getByText(/40\.00/)).toBeDefined();
    expect(document.querySelector("time")?.getAttribute("datetime")).toBe(
      "2026-12-10T10:00:00.000Z",
    );
  });
});

describe("DisputesTable", () => {
  const dispute: Dispute = {
    id: "e3c9f5a2-8d74-4a0c-9f36-9b2d4c7e0a33",
    payment_id: "5b1c0d2e-7a41-4c3b-9f10-2d6e8a4b7c01",
    provider_dispute_id: "dp_1",
    amount_minor: 5000,
    currency: "EUR",
    reason: "product_not_received",
    status: "needs_response",
    evidence_due_by: "2026-12-20T00:00:00.000Z",
    created_at: "2026-12-10T10:00:00.000Z",
    updated_at: "2026-12-10T10:00:00.000Z",
  };

  it("shows the payment as a link, the amount, the reason and the status in words", () => {
    render(<DisputesTable disputes={[dispute]} />);

    const link = screen.getByRole("link", { name: "Payment 5b1c0d2e" });
    expect(link.getAttribute("href")).toBe(`/payments/${dispute.payment_id}`);
    expect(screen.getByText(/50\.00/)).toBeDefined();
    expect(screen.getByText("Product not received")).toBeDefined();
    expect(screen.getByText("Needs response")).toBeDefined();
  });

  it("shows a dash when there is nothing left to answer by", () => {
    render(<DisputesTable disputes={[{ ...dispute, status: "won", evidence_due_by: null }]} />);

    expect(screen.getByText("—")).toBeDefined();
    expect(screen.getByText("Won")).toBeDefined();
  });

  it("shows a status it does not know as it is, never as markup", () => {
    render(<DisputesTable disputes={[{ ...dispute, status: "<b>new_word</b>", reason: "x_y" }]} />);

    expect(screen.getByText("<b>new word</b>")).toBeDefined();
    expect(document.querySelector("b")).toBeNull();
  });
});

describe("disputeTone", () => {
  it.each([
    ["won", "positive"],
    ["charge_refunded", "positive"],
    ["lost", "danger"],
    ["needs_response", "pending"],
    ["warning_needs_response", "pending"],
    ["under_review", "info"],
    ["warning_closed", "neutral"],
    ["something_new", "neutral"],
    ["constructor", "neutral"],
  ])("%s is %s", (status, tone) => {
    expect(disputeTone(status)).toBe(tone);
  });
});
