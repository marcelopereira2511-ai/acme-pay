// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireActive: vi.fn(), getPaymentDetail: vi.fn() }));

vi.mock("next/link", () => ({ default: "a" }));
vi.mock("next/navigation", () => ({ notFound: vi.fn() }));
vi.mock("../lib/api/session", () => ({ requireActive: mocks.requireActive }));
vi.mock("../lib/api/client", () => ({ getPaymentDetail: mocks.getPaymentDetail }));
vi.mock("../app/(app)/payments/[id]/ledger-table", () => ({ LedgerTable: () => null }));
vi.mock("../app/(app)/payments/[id]/payment-timeline", () => ({ PaymentTimeline: () => null }));
vi.mock("../app/(app)/payments/[id]/refund-dialog", () => ({ RefundDialog: () => null }));
vi.mock("../app/(app)/payments/[id]/refunds-table", () => ({ RefundsTable: () => null }));

import PaymentDetailPage from "../app/(app)/payments/[id]/page";
import type { PaymentStatus } from "../lib/api/types";

afterEach(cleanup);

function paymentWithStatus(status: PaymentStatus, checkoutUrl: string | null) {
  return {
    id: "11111111-2222-4333-8444-555555555555",
    status,
    amount_minor: 1200,
    currency: "EUR",
    description: "Order 1",
    checkout_url: checkoutUrl,
    provider_payment_id: null,
    created_at: "2026-12-11T10:00:00.000Z",
    updated_at: "2026-12-11T10:01:00.000Z",
    refunded_minor: 0,
    events: [],
    ledger_entries: [],
    refunds: [],
  };
}

async function show(status: PaymentStatus, checkoutUrl: string | null): Promise<void> {
  mocks.requireActive.mockResolvedValue({ merchant: { merchant_id: "m-1", role: "owner" } });
  mocks.getPaymentDetail.mockResolvedValue(paymentWithStatus(status, checkoutUrl));
  render(await PaymentDetailPage({ params: Promise.resolve({ id: "p-1" }) }));
}

describe("the checkout link on a payment's page", () => {
  it("is there while the payment is open", async () => {
    await show("open", "https://checkout.stripe.com/c/pay/cs_test_1");

    expect(screen.getByRole("link", { name: /open checkout/i })).toBeTruthy();
  });

  it.each(["paid", "pending", "failed", "expired"] as const)(
    "is gone once the payment is %s, even if the address is still stored",
    async (status) => {
      await show(status, "https://checkout.stripe.com/c/pay/cs_test_1");

      expect(screen.queryByRole("link", { name: /open checkout/i })).toBeNull();
    },
  );

  it("is not shown without an address", async () => {
    await show("open", null);

    expect(screen.queryByRole("link", { name: /open checkout/i })).toBeNull();
  });
});
