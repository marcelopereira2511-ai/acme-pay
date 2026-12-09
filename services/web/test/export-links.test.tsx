// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ExportLinks } from "../app/(app)/payments/export-links";
import type { PaymentFilters } from "../lib/payment-filters";

afterEach(cleanup);

const NONE: PaymentFilters = { q: undefined, statuses: [], from: undefined, to: undefined };
const FILTERED: PaymentFilters = {
  q: "coffee",
  statuses: ["paid"],
  from: "2026-11-02",
  to: undefined,
};

const hrefOf = (name: string | RegExp) => screen.getByRole("link", { name }).getAttribute("href");

describe("ExportLinks", () => {
  it("offers the three files, in a region of their own", () => {
    render(<ExportLinks filters={NONE} />);

    expect(screen.getByRole("navigation", { name: "Export as CSV" })).toBeDefined();
    expect(hrefOf("Payments")).toBe("/exports/payments");
    expect(hrefOf("Reconciliation")).toBe("/exports/reconciliation");
    expect(hrefOf("Ledger")).toBe("/exports/ledger");
  });

  it("carries the list's filters to the payments and the reconciliation, the dates alone to the ledger", () => {
    render(<ExportLinks filters={FILTERED} />);

    expect(hrefOf("Payments")).toBe("/exports/payments?q=coffee&status=paid&from=2026-11-02");
    expect(hrefOf("Reconciliation")).toBe(
      "/exports/reconciliation?q=coffee&status=paid&from=2026-11-02",
    );
    expect(hrefOf("Ledger")).toBe("/exports/ledger?from=2026-11-02");
  });

  it("says the filters apply, so nobody downloads the whole list believing it filtered", () => {
    render(<ExportLinks filters={FILTERED} />);

    expect(screen.getByText(/current filters/i)).toBeDefined();
  });

  it("is a plain link and not a download: a refusal comes back as a page, which a download would save as a file", () => {
    render(<ExportLinks filters={NONE} />);

    for (const link of screen.getAllByRole("link")) {
      expect(link.hasAttribute("download")).toBe(false);
    }
  });
});
