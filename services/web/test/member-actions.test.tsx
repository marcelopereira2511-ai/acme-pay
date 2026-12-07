// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ changeMemberRole: vi.fn(), removeMember: vi.fn() }));
vi.mock("../lib/team-actions", () => actions);

import { MemberActions } from "../app/(app)/team/member-actions";

const MEMBER = "3a7c1e90-2222-4a00-8000-000000000002";
const MERCHANT = "00000000-0000-4000-8000-000000000001";

type Props = Parameters<typeof MemberActions>[0];

function renderActions(overrides: Partial<Props> = {}) {
  return render(
    <MemberActions
      merchantId={MERCHANT}
      userId={MEMBER}
      memberRole="developer"
      actorRole="owner"
      isSelf={false}
      isDemo={false}
      {...overrides}
    />,
  );
}

beforeEach(() => {
  actions.changeMemberRole.mockReset().mockResolvedValue({});
  actions.removeMember.mockReset().mockResolvedValue({});
});
afterEach(cleanup);

describe("what the team page offers to whom", () => {
  it.each([
    ["an analyst", { actorRole: "analyst" as const }],
    ["a developer", { actorRole: "developer" as const }],
    ["a support member", { actorRole: "support" as const }],
  ])("%s is offered nothing", (_label, overrides) => {
    renderActions(overrides);

    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("nobody is offered anything about themselves", () => {
    renderActions({ isSelf: true });

    expect(screen.queryByRole("button")).toBeNull();
  });

  it("the demo merchant's team is read-only for everyone", () => {
    renderActions({ isDemo: true });

    expect(screen.queryByRole("button")).toBeNull();
  });

  it("an admin is offered nothing about an owner", () => {
    renderActions({ actorRole: "admin", memberRole: "owner" });

    expect(screen.queryByRole("button")).toBeNull();
  });

  it("an owner may give any role, and an admin any role but owner", () => {
    const { unmount } = renderActions({ actorRole: "owner" });
    const ownerOptions = screen.getAllByRole("option").map((option) => option.textContent);
    unmount();
    renderActions({ actorRole: "admin" });
    const adminOptions = screen.getAllByRole("option").map((option) => option.textContent);

    expect(ownerOptions).toEqual(["Owner", "Admin", "Developer", "Analyst", "Support"]);
    expect(adminOptions).toEqual(["Admin", "Developer", "Analyst", "Support"]);
  });
});

describe("changing a role", () => {
  const select = () => screen.getByRole("combobox") as HTMLSelectElement;
  const save = () => screen.getByRole("button", { name: /save role/i }) as HTMLButtonElement;

  it("starts on the member's own role, with nothing to save", () => {
    renderActions({ memberRole: "analyst" });

    expect(select().value).toBe("analyst");
    expect(save().disabled).toBe(true);
  });

  it("names the select for the member it belongs to", () => {
    renderActions();

    expect(select().getAttribute("aria-label")).toMatch(/3a7c1e90/);
  });

  it("sends the chosen role to the action", async () => {
    renderActions();
    fireEvent.change(select(), { target: { value: "support" } });
    expect(save().disabled).toBe(false);

    await act(async () => {
      fireEvent.click(save());
    });

    await waitFor(() => expect(actions.changeMemberRole).toHaveBeenCalledTimes(1));
    const [merchantId, userId, , data] = actions.changeMemberRole.mock.calls[0] as [
      string,
      string,
      unknown,
      FormData,
    ];
    expect(merchantId).toBe(MERCHANT);
    expect(userId).toBe(MEMBER);
    expect(data.get("role")).toBe("support");
  });

  it("shows why it failed, to a screen reader as well, and keeps the choice", async () => {
    actions.changeMemberRole.mockResolvedValue({ error: "You are not allowed to do that." });
    renderActions();
    fireEvent.change(select(), { target: { value: "owner" } });

    await act(async () => {
      fireEvent.click(save());
    });

    expect((await screen.findByRole("alert")).textContent).toBe("You are not allowed to do that.");
    expect(select().value).toBe("owner");
  });
});

describe("removing a member", () => {
  async function openDialog() {
    fireEvent.click(screen.getByRole("button", { name: /^remove member/i }));
    await screen.findByRole("dialog");
  }

  function confirmButton(): HTMLButtonElement {
    const button = document.querySelector<HTMLButtonElement>(
      '[role="dialog"] button[type="submit"]',
    );
    if (button === null) {
      throw new Error("no confirm button in the dialog");
    }
    return button;
  }

  it("names the button for the member it belongs to", () => {
    renderActions();

    expect(
      screen.getByRole("button", { name: /^remove member/i }).getAttribute("aria-label"),
    ).toMatch(/3a7c1e90/);
  });

  it("asks first, and says what it means", async () => {
    renderActions();

    await openDialog();

    const text = screen.getByRole("dialog").textContent ?? "";
    expect(text).toMatch(/loses access/i);
    expect(text).toMatch(/audit log/i);
    // There is no way to add a member back yet: the dialog must not promise one.
    expect(text).not.toMatch(/add them again/i);
    expect(actions.removeMember).not.toHaveBeenCalled();
  });

  it("removes only when the confirmation is pressed", async () => {
    renderActions();
    await openDialog();

    await act(async () => {
      fireEvent.click(confirmButton());
    });

    await waitFor(() => expect(actions.removeMember).toHaveBeenCalledTimes(1));
    // The merchant the page shows, then the member.
    expect(actions.removeMember.mock.calls[0]?.slice(0, 2)).toEqual([MERCHANT, MEMBER]);
  });

  it("does nothing when it is cancelled", async () => {
    renderActions();
    await openDialog();

    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(actions.removeMember).not.toHaveBeenCalled();
  });

  it("shows why it failed, and stays open for another try", async () => {
    actions.removeMember.mockResolvedValue({ error: "You are not allowed to do that." });
    renderActions();
    await openDialog();

    await act(async () => {
      fireEvent.click(confirmButton());
    });

    expect((await screen.findByRole("alert")).textContent).toBe("You are not allowed to do that.");
    expect(screen.getByRole("dialog")).not.toBeNull();
  });
});
