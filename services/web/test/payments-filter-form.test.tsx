// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: "a" }));

import { PaymentsFilterForm } from "../app/(app)/payments/payments-filter-form";
import type { PaymentFilters } from "../lib/payment-filters";

const NONE: PaymentFilters = { q: undefined, statuses: [], from: undefined, to: undefined };

afterEach(cleanup);

describe("the payments filter form", () => {
  it("is a plain GET form to the payments page, so it works with no script and can be bookmarked", () => {
    render(<PaymentsFilterForm filters={NONE} />);

    // The <search> element is the landmark; the test library does not know it as a role yet.
    expect(document.querySelector("search")?.getAttribute("aria-label")).toBe("Filter payments");
    const form = document.querySelector("form") as HTMLFormElement;
    expect(form.getAttribute("method")?.toLowerCase()).toBe("get");
    expect(form.getAttribute("action")).toBe("/payments");
  });

  it("labels every field", () => {
    render(<PaymentsFilterForm filters={NONE} />);

    expect((screen.getByLabelText("Search") as HTMLInputElement).type).toBe("search");
    expect((screen.getByLabelText("From") as HTMLInputElement).type).toBe("date");
    expect((screen.getByLabelText("To") as HTMLInputElement).type).toBe("date");
    expect(screen.getByRole("group", { name: "Status" })).not.toBeNull();
    expect(screen.getAllByRole("checkbox")).toHaveLength(6);
  });

  it("names the fields as the page reads them", () => {
    render(<PaymentsFilterForm filters={NONE} />);

    expect(screen.getByLabelText("Search").getAttribute("name")).toBe("q");
    expect(screen.getByLabelText("From").getAttribute("name")).toBe("from");
    expect(screen.getByLabelText("To").getAttribute("name")).toBe("to");
    for (const box of screen.getAllByRole("checkbox")) {
      expect(box.getAttribute("name")).toBe("status");
    }
  });

  it("shows the filters that are set", () => {
    render(
      <PaymentsFilterForm
        filters={{ q: "coffee", statuses: ["open", "paid"], from: "2026-11-02", to: "2026-11-30" }}
      />,
    );

    expect((screen.getByLabelText("Search") as HTMLInputElement).value).toBe("coffee");
    expect((screen.getByLabelText("From") as HTMLInputElement).value).toBe("2026-11-02");
    expect((screen.getByLabelText("To") as HTMLInputElement).value).toBe("2026-11-30");
    const checked = screen
      .getAllByRole("checkbox")
      .filter((box) => (box as HTMLInputElement).checked)
      .map((box) => (box as HTMLInputElement).value);
    expect(checked).toEqual(["open", "paid"]);
  });

  it("offers to clear the filters only when there are some", () => {
    const { unmount } = render(<PaymentsFilterForm filters={NONE} />);
    expect(screen.queryByRole("link", { name: /clear/i })).toBeNull();
    unmount();

    render(<PaymentsFilterForm filters={{ ...NONE, q: "x" }} />);
    expect(screen.getByRole("link", { name: /clear/i }).getAttribute("href")).toBe("/payments");
  });
});
