// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireActive: vi.fn(),
  listTeam: vi.fn(),
  listInvitations: vi.fn(),
}));

vi.mock("../lib/api/session", () => ({ requireActive: mocks.requireActive }));
vi.mock("../lib/api/client", () => ({
  listTeam: mocks.listTeam,
  listInvitations: mocks.listInvitations,
}));
vi.mock("../app/(app)/team/team-table", () => ({ TeamTable: () => <p>team table</p> }));
vi.mock("../app/(app)/team/invite-form", () => ({ InviteForm: () => <p>invite form</p> }));
vi.mock("../app/(app)/team/pending-invitations", () => ({
  PendingInvitations: () => <p>pending list</p>,
}));

import TeamPage from "../app/(app)/team/page";

afterEach(cleanup);

function signedInAs(role: string, invitationsEnabled: boolean, isDemo = false): void {
  mocks.requireActive.mockResolvedValue({
    merchant: { merchant_id: "m-1", role, is_demo: isDemo },
    me: { user_id: "u-1", invitations_enabled: invitationsEnabled },
  });
}

async function show(): Promise<void> {
  render(await TeamPage());
}

describe("the team page and invitations", () => {
  beforeEach(() => {
    mocks.listTeam.mockResolvedValue({ data: [{ user_id: "u-1" }], nextCursor: null });
    mocks.listInvitations.mockResolvedValue([]);
  });

  it("offers the invite form when invitations are on", async () => {
    signedInAs("owner", true);

    await show();

    expect(screen.getByText("invite form")).toBeTruthy();
    expect(screen.queryByText(/invitations are turned off/i)).toBeNull();
  });

  it("says invitations are off, and shows no form, when the API has them off", async () => {
    signedInAs("owner", false);

    await show();

    expect(screen.queryByText("invite form")).toBeNull();
    expect(screen.getByText(/invitations are turned off/i)).toBeTruthy();
  });

  it("shows nothing about invitations to a role that may not manage the team", async () => {
    signedInAs("developer", false);

    await show();

    expect(screen.queryByText("invite form")).toBeNull();
    expect(screen.queryByText(/invitations are turned off/i)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Invite someone" })).toBeNull();
  });
});
