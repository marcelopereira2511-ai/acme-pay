// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ sendInvitation: vi.fn() }));
vi.mock("../lib/invitation-actions", () => actions);

import { InviteForm } from "../app/(app)/team/invite-form";
import { TeamStatus } from "../app/(app)/team/team-status";

const MERCHANT = "00000000-0000-4000-8000-000000000001";

beforeEach(() => {
  vi.clearAllMocks();
  actions.sendInvitation.mockResolvedValue({ done: true });
});
afterEach(cleanup);

function view(roles: readonly ("owner" | "admin" | "developer" | "analyst" | "support")[]) {
  return render(
    <TeamStatus>
      <InviteForm merchantId={MERCHANT} roles={roles} />
    </TeamStatus>,
  );
}

function email(): HTMLInputElement {
  return screen.getByLabelText("Email address") as HTMLInputElement;
}
function role(): HTMLSelectElement {
  return screen.getByLabelText("Role") as HTMLSelectElement;
}
async function send(address: string, chosen?: string): Promise<void> {
  fireEvent.change(email(), { target: { value: address } });
  if (chosen !== undefined) {
    fireEvent.change(role(), { target: { value: chosen } });
  }
  await act(async () => {
    fireEvent.submit(email().closest("form") as HTMLFormElement);
  });
}

describe("the invitation form", () => {
  it("asks for an address and a role, both labelled, and offers only the roles it is given", () => {
    view(["admin", "developer", "analyst", "support"]);

    expect(email().type).toBe("email");
    expect(email().required).toBe(true);
    expect([...role().options].map((option) => option.value)).toEqual([
      "admin",
      "developer",
      "analyst",
      "support",
    ]);
    expect(screen.getByRole("button", { name: "Send invitation" })).toBeTruthy();
  });

  it("sends the address and the role that were chosen, for the merchant it is shown for", async () => {
    view(["admin", "developer", "analyst"]);

    await send("person@example.com", "developer");

    expect(actions.sendInvitation).toHaveBeenCalledTimes(1);
    const [merchantId, , data] = actions.sendInvitation.mock.calls[0] as [
      string,
      unknown,
      FormData,
    ];
    expect(merchantId).toBe(MERCHANT);
    expect(data.get("email")).toBe("person@example.com");
    expect(data.get("role")).toBe("developer");
  });

  it("says what went wrong, marks the field, and keeps what was typed", async () => {
    actions.sendInvitation.mockResolvedValue({
      error: "That address already has an account, so it cannot be invited from here.",
      email: "person@example.com",
      role: "developer",
    });
    view(["admin", "developer", "analyst"]);

    await send("person@example.com", "developer");

    expect((await screen.findByRole("alert")).textContent).toContain("already has an account");
    expect(email().getAttribute("aria-invalid")).toBe("true");
    expect(email().value).toBe("person@example.com");
    expect(role().value).toBe("developer");
  });

  it("empties the address once the invitation is sent, and says so", async () => {
    view(["analyst", "support"]);

    await send("person@example.com");

    expect(email().value).toBe("");
    expect(screen.getByRole("status").textContent).toContain("Invitation sent");
  });
});
