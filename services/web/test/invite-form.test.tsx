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

  it("starts on the least privileged role it is given, and on a role that is still offered", () => {
    const { rerender } = view(["admin", "developer", "support"]);
    expect(role().value).toBe("support");

    fireEvent.change(role(), { target: { value: "admin" } });
    expect(role().value).toBe("admin");

    // The role chosen is no longer offered (the person was demoted): the form falls back.
    rerender(
      <TeamStatus>
        <InviteForm merchantId={MERCHANT} roles={["developer", "support"]} />
      </TeamStatus>,
    );
    expect(role().value).toBe("support");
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

  it("sends the role it starts on when none was chosen", async () => {
    view(["admin", "developer", "analyst"]);

    await send("person@example.com");

    const data = actions.sendInvitation.mock.calls[0]?.[2] as FormData;
    expect(data.get("role")).toBe("analyst");
  });

  it("does not send a second invitation while the first is under way", async () => {
    let release: (value: unknown) => void = () => undefined;
    actions.sendInvitation.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    view(["analyst"]);
    fireEvent.change(email(), { target: { value: "person@example.com" } });
    const formElement = email().closest("form") as HTMLFormElement;

    await act(async () => {
      fireEvent.submit(formElement);
    });
    await act(async () => {
      fireEvent.submit(formElement);
    });

    expect(screen.getByRole("button", { name: "Sending…" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    await act(async () => {
      release({ done: true });
    });
    // React queues an action started while another runs: the count is read after the first ended.
    expect(actions.sendInvitation).toHaveBeenCalledTimes(1);
  });

  it("says what went wrong, marks the address when it is the address, and keeps what was typed", async () => {
    actions.sendInvitation.mockResolvedValue({
      error: "That address already has an account, so it cannot be invited from here.",
      field: "email",
    });
    view(["admin", "developer", "analyst"]);

    await send("person@example.com", "developer");

    expect((await screen.findByRole("alert")).textContent).toContain("already has an account");
    expect(email().getAttribute("aria-invalid")).toBe("true");
    expect(email().getAttribute("aria-describedby")).toMatch(/error.*hint/);
    expect(email().value).toBe("person@example.com");
    expect(role().value).toBe("developer");
  });

  it("does not mark the address for a failure that is not about it", async () => {
    actions.sendInvitation.mockResolvedValue({
      error: "Too many attempts. Wait a minute and try again.",
    });
    view(["analyst"]);

    await send("person@example.com");

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(email().getAttribute("aria-invalid")).toBe("false");
  });

  it("takes the message away once the address is edited", async () => {
    actions.sendInvitation.mockResolvedValue({ error: "No.", field: "email" });
    view(["analyst"]);
    await send("person@example.com");
    expect(await screen.findByRole("alert")).toBeTruthy();

    fireEvent.change(email(), { target: { value: "other@example.com" } });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(email().getAttribute("aria-invalid")).toBe("false");
  });

  it("empties the address once the invitation is sent, and says so each time", async () => {
    actions.sendInvitation.mockImplementation(async () => ({ done: true }));
    view(["analyst", "support"]);

    await send("person@example.com");
    expect(email().value).toBe("");
    const first = screen.getByRole("status").textContent;
    expect(first).toContain("Invitation sent");

    await send("second@example.com");
    expect(email().value).toBe("");
    // The same words again must still be a change a screen reader notices.
    expect(screen.getByRole("status").textContent).not.toBe(first);
  });
});
