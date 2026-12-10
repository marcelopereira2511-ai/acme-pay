// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: "a" }));

import { AuditFilterForm } from "../app/(app)/audit/audit-filter-form";
import { AuditTable } from "../app/(app)/audit/audit-table";
import type { AuditEntry } from "../lib/api/types";

afterEach(cleanup);

const ENTRY: AuditEntry = {
  id: "7",
  actor_user_id: "3a7c1e90-2222-4a00-8000-000000000002",
  action: "team.role_changed",
  target: "c4e8b215-3333-4a00-8000-000000000003",
  detail: { from: "analyst", to: "developer" },
  trace_id: "req_7f3a9c21d0b4",
  occurred_at: "2026-11-22T14:00:00.000Z",
};

describe("the audit filter form", () => {
  it("is a plain GET form to the audit page, with a labelled action list", () => {
    render(<AuditFilterForm action={undefined} />);

    expect(document.querySelector("search")?.getAttribute("aria-label")).toBe(
      "Filter the audit log",
    );
    const form = document.querySelector("form") as HTMLFormElement;
    expect(form.getAttribute("method")?.toLowerCase()).toBe("get");
    expect(form.getAttribute("action")).toBe("/audit");
    const select = screen.getByLabelText("Action") as HTMLSelectElement;
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "All actions",
      "Role changed",
      "Member removed",
      "Refund requested",
      "Account erased",
      "Merchant created",
      "Invitation sent",
      "Invitation revoked",
      "Member joined",
      "Payments exported",
      "Ledger exported",
      "Reconciliation exported",
      "Webhook sent back",
      "Finding acknowledged",
      "Payout made",
      "Webhook endpoint added",
      "Webhook endpoint changed",
      "Webhook secret rotated",
      "Webhook endpoint removed",
      "Webhook test sent",
      "Webhook delivery resent",
    ]);
  });

  it("selects the action in use and offers to clear it", () => {
    render(<AuditFilterForm action="refund.requested" />);

    expect((screen.getByLabelText("Action") as HTMLSelectElement).value).toBe("refund.requested");
    expect(screen.getByRole("link", { name: "Clear filter" })).toBeTruthy();
  });

  it("keeps an action it does not list, so it can be seen and cleared", () => {
    render(<AuditFilterForm action="thing.happened" />);

    expect((screen.getByLabelText("Action") as HTMLSelectElement).value).toBe("thing.happened");
  });
});

describe("the audit table", () => {
  it("shows what was done, by whom, to whom and in which request", () => {
    render(<AuditTable entries={[ENTRY]} />);

    const row = within(screen.getByRole("table", { name: "Audit log" })).getAllByRole("row")[1];
    expect(row?.textContent).toContain("Role changed");
    expect(row?.textContent).toContain("3a7c1e90");
    expect(row?.textContent).toContain("analyst → developer");
  });

  it("shows a dash where an entry has no target, detail or request", () => {
    const bare: AuditEntry = {
      ...ENTRY,
      action: "account.erased",
      target: null,
      detail: {},
      trace_id: null,
    };
    render(<AuditTable entries={[bare]} />);

    const cells = screen.getAllByRole("row")[1]?.querySelectorAll("td") ?? [];
    expect([...cells].slice(2, 5).map((cell) => cell.textContent)).toEqual(["—", "—", "—"]);
  });

  it("shows markup in a detail as text, never as markup", () => {
    const hostile: AuditEntry = {
      ...ENTRY,
      action: "thing.happened",
      detail: { note: "<img src=x onerror=alert(1)>" },
    };
    render(<AuditTable entries={[hostile]} />);

    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("note: <img src=x onerror=alert(1)>")).toBeTruthy();
  });
});
