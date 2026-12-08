// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: "a" }));
const actions = vi.hoisted(() => ({ acceptInvitation: vi.fn(), declineInvitation: vi.fn() }));
vi.mock("../lib/invitation-actions", () => actions);

import { MyInvitations } from "../app/(account)/invitations/my-invitations";
import type { MyInvitation } from "../lib/api/types";

const ONE: MyInvitation = {
  id: "7d3b2e1a-9999-4a00-8000-000000000009",
  merchant_name: "Acme Coffee Roasters",
  role: "developer",
  created_at: "2026-11-22T12:00:00.000Z",
  expires_at: "2026-11-29T12:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  actions.acceptInvitation.mockResolvedValue({});
  actions.declineInvitation.mockResolvedValue({ done: true });
});
afterEach(cleanup);

describe("the invitations made for the signed-in person", () => {
  it("names the merchant and the role of each", () => {
    render(<MyInvitations invitations={[ONE]} />);

    expect(screen.getByText("Acme Coffee Roasters")).toBeTruthy();
    expect(screen.getByText(/Developer/)).toBeTruthy();
  });

  it("accepts the one whose button was pressed", async () => {
    render(<MyInvitations invitations={[ONE]} />);

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Accept invitation to Acme Coffee Roasters" }),
      );
    });

    expect(actions.acceptInvitation.mock.calls[0]?.[0]).toBe(ONE.id);
  });

  it("declines the one whose button was pressed", async () => {
    render(<MyInvitations invitations={[ONE]} />);

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Decline invitation to Acme Coffee Roasters" }),
      );
    });

    expect(actions.declineInvitation.mock.calls[0]?.[0]).toBe(ONE.id);
  });

  it("says what went wrong next to the invitation", async () => {
    actions.acceptInvitation.mockResolvedValue({ error: "This invitation is no longer open." });
    render(<MyInvitations invitations={[ONE]} />);

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Accept invitation to Acme Coffee Roasters" }),
      );
    });

    expect((await screen.findByRole("alert")).textContent).toContain("no longer open");
  });

  it("says there is none when there is none, and where to go on", () => {
    render(<MyInvitations invitations={[]} />);

    expect(screen.getByText(/no pending invitations/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: /continue/i })).toBeTruthy();
  });
});
