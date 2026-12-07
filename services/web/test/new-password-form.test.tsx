// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NewPasswordForm } from "../components/forms/NewPasswordForm";

afterEach(cleanup);

function renderForm(action = vi.fn().mockResolvedValue({})) {
  render(<NewPasswordForm action={action} submitLabel="Save password" pendingLabel="Saving…" />);
  return action;
}

function field(label: string): HTMLInputElement {
  return screen.getByLabelText(label) as HTMLInputElement;
}

describe("the new-password form", () => {
  it("asks for the password twice, hidden, and tells the browser they are new", () => {
    renderForm();

    for (const label of ["New password", "Type it again"]) {
      expect(field(label).type).toBe("password");
      expect(field(label).autocomplete).toBe("new-password");
    }
  });

  it("says how long the password must be before anything is typed", () => {
    renderForm();

    expect(screen.getByText(/at least 12 characters/i)).not.toBeNull();
  });

  it("sends both entries to the action", async () => {
    const action = renderForm();
    fireEvent.change(field("New password"), { target: { value: "correct horse battery" } });
    fireEvent.change(field("Type it again"), { target: { value: "correct horse battery" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save password" }));
    });

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    const sent = action.mock.calls[0]?.[1] as FormData;
    expect(sent.get("password")).toBe("correct horse battery");
    expect(sent.get("confirm")).toBe("correct horse battery");
  });

  it("shows what the action says is wrong, to a screen reader as well, and marks the fields", async () => {
    renderForm(vi.fn().mockResolvedValue({ error: "The two passwords do not match." }));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save password" }));
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("The two passwords do not match.");
    expect(field("New password").getAttribute("aria-invalid")).toBe("true");
    const described = (field("New password").getAttribute("aria-describedby") ?? "").split(" ");
    expect(described).toContain(alert.id);
    // The hint about the length is not lost when an error is shown as well.
    expect(described.length).toBe(2);
    expect(field("Type it again").getAttribute("aria-describedby")).toBe(alert.id);
  });

  it("shows no error before anything went wrong", () => {
    renderForm();

    expect(screen.queryByRole("alert")).toBeNull();
    expect(field("New password").getAttribute("aria-invalid")).toBe("false");
  });
});
