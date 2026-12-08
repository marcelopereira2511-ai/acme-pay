// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ revokeInvitation: vi.fn() }));
vi.mock("../lib/invitation-actions", () => actions);

import { PendingInvitations } from "../app/(app)/team/pending-invitations";
import { TeamStatus } from "../app/(app)/team/team-status";
import type { PendingInvitation } from "../lib/api/types";

const MERCHANT = "00000000-0000-4000-8000-000000000001";
const INVITATIONS: PendingInvitation[] = [
  {
    id: "5b1f0c9e-7777-4a00-8000-000000000007",
    role: "analyst",
    invited_by: "3a7c1e90-2222-4a00-8000-000000000002",
    created_at: "2026-11-22T12:00:00.000Z",
    expires_at: "2026-11-29T12:00:00.000Z",
  },
  {
    id: "6c2a1d0f-8888-4a00-8000-000000000008",
    role: "support",
    invited_by: "preview-user",
    created_at: "2026-11-21T12:00:00.000Z",
    expires_at: "2026-11-28T12:00:00.000Z",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  actions.revokeInvitation.mockResolvedValue({ done: true });
});
afterEach(cleanup);

function view(invitations: readonly PendingInvitation[]) {
  return render(
    <TeamStatus>
      <PendingInvitations merchantId={MERCHANT} invitations={invitations} />
    </TeamStatus>,
  );
}

describe("the pending invitations", () => {
  it("lists each one with its role, who made it and when it runs out", () => {
    view(INVITATIONS);

    const rows = within(screen.getByRole("table", { name: "Pending invitations" })).getAllByRole(
      "row",
    );
    expect(rows).toHaveLength(3);
    expect(rows[1]?.textContent).toContain("Analyst");
    expect(rows[1]?.textContent).toContain("3a7c1e90");
    expect(rows[2]?.textContent).toContain("Support");
  });

  it("says there is none when there is none", () => {
    view([]);

    expect(screen.getByText("No pending invitations.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("names each button by what it acts on, and keeps the visible words in the name", () => {
    view(INVITATIONS);

    const names = screen
      .getAllByRole("button", { name: /^Revoke/ })
      .map((button) => button.textContent);
    expect(names[0]).toContain("Revoke invitation as Analyst, open until");
    expect(names[1]).toContain("Revoke invitation as Support, open until");
  });

  it("revokes the one whose button was pressed, for the merchant it is shown for", async () => {
    view(INVITATIONS);

    const buttons = screen.getAllByRole("button", { name: /^Revoke invitation/ });
    expect(buttons).toHaveLength(2);
    await act(async () => {
      fireEvent.click(buttons[1] as HTMLElement);
    });

    expect(actions.revokeInvitation).toHaveBeenCalledTimes(1);
    expect(actions.revokeInvitation.mock.calls[0]?.slice(0, 2)).toEqual([
      MERCHANT,
      INVITATIONS[1]?.id,
    ]);
  });

  it("does not revoke twice while the first is under way", async () => {
    let release: (value: unknown) => void = () => undefined;
    actions.revokeInvitation.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    view(INVITATIONS);
    const button = screen.getAllByRole("button", { name: /^Revoke invitation/ })[0] as HTMLElement;

    await act(async () => {
      fireEvent.click(button);
    });
    await act(async () => {
      fireEvent.click(button);
    });

    await act(async () => {
      release({ done: true });
    });
    expect(actions.revokeInvitation).toHaveBeenCalledTimes(1);
  });

  it("says it when it worked, and moves the focus to the list, which stays", async () => {
    view(INVITATIONS);

    await act(async () => {
      fireEvent.click(
        screen.getAllByRole("button", { name: /^Revoke invitation/ })[0] as HTMLElement,
      );
    });

    expect(screen.getByRole("status").textContent).toContain("Invitation revoked");
    expect(document.activeElement).toBe(screen.getByRole("table").parentElement);
  });

  it("says what went wrong next to the invitation", async () => {
    actions.revokeInvitation.mockResolvedValueOnce({
      error: "This invitation was not found. It may have been taken back already.",
    });
    view(INVITATIONS);

    await act(async () => {
      fireEvent.click(
        screen.getAllByRole("button", { name: /^Revoke invitation/ })[0] as HTMLElement,
      );
    });

    expect((await screen.findByRole("alert")).textContent).toContain("not found");
  });

  it("says so, and shows nothing else, when the list could not be read", () => {
    view(undefined as unknown as readonly PendingInvitation[]);

    expect(screen.getByText(/could not be loaded/)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});
