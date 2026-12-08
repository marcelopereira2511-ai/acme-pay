// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ changeMemberRole: vi.fn(), removeMember: vi.fn() }));
vi.mock("../lib/team-actions", () => actions);

import { MemberActions } from "../app/(app)/team/member-actions";
import { TEAM_MEMBERS_ID, TeamStatus } from "../app/(app)/team/team-status";

const MEMBER = "3a7c1e90-2222-4a00-8000-000000000002";
const MERCHANT = "00000000-0000-4000-8000-000000000001";

type Props = Parameters<typeof MemberActions>[0];

function tree(overrides: Partial<Props> = {}) {
  return (
    <TeamStatus>
      <div id={TEAM_MEMBERS_ID} tabIndex={-1}>
        <MemberActions
          merchantId={MERCHANT}
          userId={MEMBER}
          memberRole="developer"
          actorRole="owner"
          isSelf={false}
          isDemo={false}
          {...overrides}
        />
      </div>
    </TeamStatus>
  );
}

function renderActions(overrides: Partial<Props> = {}) {
  return render(tree(overrides));
}

/** A promise the test settles by hand, to look at the page while a request is out. */
function deferred<T>() {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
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

  it("an owner is offered the controls over another owner", () => {
    renderActions({ actorRole: "owner", memberRole: "owner" });

    expect(screen.getByRole("combobox")).not.toBeNull();
    expect(screen.getByRole("button", { name: /^remove member/i })).not.toBeNull();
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
  const save = () => screen.getByRole("button", { name: /^sav(e|ing) role/i }) as HTMLButtonElement;

  it("starts on the member's own role, with nothing to save", () => {
    renderActions({ memberRole: "analyst" });

    expect(select().value).toBe("analyst");
    expect(save().disabled).toBe(true);
  });

  it("names the select for the member it belongs to", () => {
    renderActions();

    expect(select().getAttribute("aria-label")).toMatch(/3a7c1e90/);
  });

  it("sends the chosen role, for the merchant and the member the page shows", async () => {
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
    // Not the first option: a form that reset itself would go back to that one.
    fireEvent.change(select(), { target: { value: "support" } });

    await act(async () => {
      fireEvent.click(save());
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("You are not allowed to do that.");
    expect(select().value).toBe("support");
    expect(select().getAttribute("aria-describedby")).toBe(alert.id);
  });

  it("is off while the request is out, and its name says so", async () => {
    const answer = deferred<{ done: true }>();
    actions.changeMemberRole.mockReturnValue(answer.promise);
    renderActions();
    fireEvent.change(select(), { target: { value: "support" } });

    await act(async () => {
      fireEvent.click(save());
    });

    await waitFor(() => expect(select().disabled).toBe(true));
    expect(save().disabled).toBe(true);
    expect(save().getAttribute("aria-label")).toMatch(/^saving role/i);
    expect(save().textContent).toBe("Saving…");
    await act(async () => {
      answer.settle({ done: true });
    });
  });

  it("says it was done, and keeps the focus on the select, which Save no longer holds", async () => {
    actions.changeMemberRole.mockResolvedValue({ done: true });
    renderActions();
    fireEvent.change(select(), { target: { value: "support" } });

    await act(async () => {
      fireEvent.click(save());
    });

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(/changed to Support/),
    );
    expect(document.activeElement).toBe(select());
  });

  it("shows a role that someone else changed, instead of sending the old one back", () => {
    const { rerender } = renderActions({ memberRole: "developer" });

    rerender(tree({ memberRole: "analyst" }));

    expect(select().value).toBe("analyst");
    expect(save().disabled).toBe(true);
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

  it("asks first, and says what it means, without promising a way back", async () => {
    renderActions();

    await openDialog();

    const text = screen.getByRole("dialog").textContent ?? "";
    expect(text).toMatch(/loses access/i);
    expect(text).toMatch(/audit log/i);
    // There is no way to add a member back yet: the dialog must not promise one.
    expect(text).not.toMatch(/add them again/i);
    expect(actions.removeMember).not.toHaveBeenCalled();
  });

  it("removes only when the confirmation is pressed, the merchant and the member the page shows", async () => {
    renderActions();
    await openDialog();

    await act(async () => {
      fireEvent.click(confirmButton());
    });

    await waitFor(() => expect(actions.removeMember).toHaveBeenCalledTimes(1));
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

  it("closes when it is done, says so, and puts the focus on the list, which the row no longer holds", async () => {
    actions.removeMember.mockResolvedValue({ done: true });
    renderActions();
    await openDialog();

    await act(async () => {
      fireEvent.click(confirmButton());
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("status").textContent).toMatch(/removed/i);
    expect(document.activeElement).toBe(document.getElementById(TEAM_MEMBERS_ID));
  });

  it("is off while the request is out", async () => {
    const answer = deferred<{ done: true }>();
    actions.removeMember.mockReturnValue(answer.promise);
    renderActions();
    await openDialog();

    await act(async () => {
      fireEvent.click(confirmButton());
    });

    await waitFor(() => expect(confirmButton().disabled).toBe(true));
    expect(confirmButton().textContent).toBe("Removing…");
    expect((screen.getByRole("button", { name: /cancel/i }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await act(async () => {
      answer.settle({ done: true });
    });
  });
});
