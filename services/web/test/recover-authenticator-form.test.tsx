// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ recoverAuthenticator: vi.fn() }));
vi.mock("../lib/recovery-actions", () => actions);

import { RecoverForm } from "../app/(auth)/recover-authenticator/recover-form";

beforeEach(() => {
  actions.recoverAuthenticator.mockReset();
});
afterEach(cleanup);

function fill(password: string, code: string): void {
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  fireEvent.change(screen.getByLabelText("Recovery code"), { target: { value: code } });
}

async function submit(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Remove my authenticator" }));
  });
}

describe("RecoverForm", () => {
  it("asks for the password and one recovery code, and sends both", async () => {
    actions.recoverAuthenticator.mockResolvedValue({});
    render(<RecoverForm />);

    fill("a password", "ABCD-EFGH-JKLM-NPQR");
    await submit();

    await waitFor(() => expect(actions.recoverAuthenticator).toHaveBeenCalled());
    const sent = actions.recoverAuthenticator.mock.calls[0]?.[1] as FormData;
    expect(sent.get("password")).toBe("a password");
    expect(sent.get("code")).toBe("ABCD-EFGH-JKLM-NPQR");
  });

  it("lets the browser and a password manager do what they do for each field", () => {
    render(<RecoverForm />);

    const password = screen.getByLabelText("Password");
    const code = screen.getByLabelText("Recovery code");
    expect(password.getAttribute("type")).toBe("password");
    expect(password.getAttribute("autocomplete")).toBe("current-password");
    expect(code.getAttribute("autocomplete")).toBe("off");
    expect(code.getAttribute("spellcheck")).toBe("false");
  });

  it("ties the format hint to the code field, and keeps it when an error is added", async () => {
    actions.recoverAuthenticator.mockResolvedValue({
      error: "That recovery code did not work.",
      field: "code",
    });
    render(<RecoverForm />);
    const code = screen.getByLabelText("Recovery code");
    const hint = screen.getByText(/Four groups of four/);
    expect(code.getAttribute("aria-describedby")).toBe(hint.id);

    await submit();

    const alert = await screen.findByRole("alert");
    expect(code.getAttribute("aria-describedby")).toBe(`${hint.id} ${alert.id}`);
  });

  it("announces a refusal and ties it to the field it is about", async () => {
    actions.recoverAuthenticator.mockResolvedValue({
      error: "That recovery code did not work.",
      field: "code",
    });
    render(<RecoverForm />);

    await submit();

    const alert = await screen.findByRole("alert");
    const code = screen.getByLabelText("Recovery code");
    expect(alert.textContent).toMatch(/did not work/);
    expect(code.getAttribute("aria-invalid")).toBe("true");
    expect(code.getAttribute("aria-describedby")).toContain(alert.id);
    expect(screen.getByLabelText("Password").getAttribute("aria-invalid")).toBe("false");
  });

  it("marks the password when the password is what was wrong", async () => {
    actions.recoverAuthenticator.mockResolvedValue({
      error: "That password did not match.",
      field: "password",
    });
    render(<RecoverForm />);

    await submit();

    await screen.findByRole("alert");
    expect(screen.getByLabelText("Password").getAttribute("aria-invalid")).toBe("true");
  });

  it("keeps the code that was typed after a refusal, and never the password", async () => {
    actions.recoverAuthenticator.mockResolvedValue({
      error: "That recovery code did not work.",
      field: "code",
      code: "ABCD-EFGH-JKLM-NPQR",
    });
    render(<RecoverForm />);

    fill("a password", "ABCD-EFGH-JKLM-NPQR");
    await submit();

    await screen.findByRole("alert");
    expect((screen.getByLabelText("Recovery code") as HTMLInputElement).value).toBe(
      "ABCD-EFGH-JKLM-NPQR",
    );
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
  });

  it("cannot be sent twice while it is working", async () => {
    let finish: (state: object) => void = () => {};
    actions.recoverAuthenticator.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<RecoverForm />);

    await submit();

    const button = screen.getByRole("button", { name: "Removing…" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    await act(async () => finish({}));
  });
});
