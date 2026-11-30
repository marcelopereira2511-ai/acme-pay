// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const action = vi.hoisted(() => ({ deleteAccount: vi.fn() }));
vi.mock("../lib/account-actions", () => action);

import { DeleteAccountDialog } from "../app/(account)/account/delete-account-dialog";
import type { DeleteAccountState } from "../lib/account-actions";

const confirmField = () => screen.getByLabelText(/type/i) as HTMLInputElement;

async function openDialog() {
  fireEvent.click(screen.getByRole("button", { name: /delete account/i }));
  await screen.findByRole("dialog");
}

/** The form's submit button, not the trigger that opened the dialog. */
function submitButton(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]');
  if (button === null) {
    throw new Error("no submit button in the dialog");
  }
  return button;
}

async function submit() {
  await act(async () => {
    fireEvent.click(submitButton());
  });
}

beforeEach(() => {
  action.deleteAccount.mockReset();
});
afterEach(cleanup);

describe("the delete-account dialog", () => {
  it("says what will be removed and what will not", async () => {
    render(<DeleteAccountDialog />);

    await openDialog();

    const text = screen.getByRole("dialog").textContent ?? "";
    expect(text).toMatch(/cannot be undone/i);
    expect(text).toMatch(/payments/i);
  });

  it("keeps the delete button off until the word is typed", async () => {
    render(<DeleteAccountDialog />);
    await openDialog();

    expect(submitButton().disabled).toBe(true);
    fireEvent.change(confirmField(), { target: { value: "dele" } });
    expect(submitButton().disabled).toBe(true);
    fireEvent.change(confirmField(), { target: { value: "delete" } });
    expect(submitButton().disabled).toBe(false);
  });

  it("sends the typed word to the action", async () => {
    action.deleteAccount.mockResolvedValue({});
    render(<DeleteAccountDialog />);
    await openDialog();
    fireEvent.change(confirmField(), { target: { value: "delete" } });

    await submit();

    expect(action.deleteAccount).toHaveBeenCalledTimes(1);
    const data = action.deleteAccount.mock.calls[0]?.[1] as FormData;
    expect(data.get("confirm")).toBe("delete");
  });

  it("shows why it failed and keeps the typed word, so a retry is one click", async () => {
    action.deleteAccount.mockResolvedValue({
      error: "Your data was removed, but your sign-in could not be deleted yet.",
      retry: true,
    });
    render(<DeleteAccountDialog />);
    await openDialog();
    fireEvent.change(confirmField(), { target: { value: "delete" } });

    await submit();

    expect((await screen.findByRole("alert")).textContent).toMatch(/data was removed/i);
    expect(confirmField().value).toBe("delete");
    expect(submitButton().textContent).toMatch(/try again/i);
    expect(submitButton().disabled).toBe(false);
  });

  describe("while the request is out", () => {
    // Its answer would have nowhere to go if the window closed under it.
    // Returns what lets the request finish: React runs an unfinished async action
    // for ever against every later one, so a test must not leave one behind.
    async function pendingDialog(): Promise<() => Promise<void>> {
      let finish: () => void = () => {};
      action.deleteAccount.mockReturnValue(
        new Promise<DeleteAccountState>((resolve) => {
          finish = () => resolve({});
        }),
      );
      render(<DeleteAccountDialog />);
      await openDialog();
      fireEvent.change(confirmField(), { target: { value: "delete" } });
      await submit();
      return async () => {
        await act(async () => finish());
      };
    }

    it("says it is deleting, and offers nothing else to press", async () => {
      const finish = await pendingDialog();

      try {
        expect(submitButton().textContent).toMatch(/deleting/i);
        expect(submitButton().disabled).toBe(true);
        expect(
          (screen.getByRole("button", { name: /cancel/i }) as HTMLButtonElement).disabled,
        ).toBe(true);
      } finally {
        await finish();
      }
    });

    it("ignores Escape, so the window stays", async () => {
      const finish = await pendingDialog();

      try {
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

        expect(screen.queryByRole("dialog")).not.toBeNull();
      } finally {
        await finish();
      }
    });
  });

  it("starts clean each time it is opened", async () => {
    action.deleteAccount.mockResolvedValue({ error: "Too many attempts.", retry: false });
    render(<DeleteAccountDialog />);
    await openDialog();
    fireEvent.change(confirmField(), { target: { value: "delete" } });
    await submit();
    await screen.findByRole("alert");

    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    await openDialog();

    expect(confirmField().value).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
