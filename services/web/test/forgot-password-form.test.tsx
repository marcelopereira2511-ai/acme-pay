// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The widget is third-party code that needs a real browser; what is tested here is
// what this page does around it, as the sign-in form's tests do.
vi.mock("altcha/external", () => ({}));
vi.mock("altcha/altcha.css", () => ({}));
vi.mock("next/link", () => ({ default: "a" }));

const actions = vi.hoisted(() => ({ requestPasswordReset: vi.fn() }));
vi.mock("../lib/password-actions", () => actions);

import { ForgotPasswordForm } from "../app/(auth)/forgot-password/forgot-password-form";

function state(name: string) {
  return new CustomEvent("statechange", { detail: { state: name } });
}

async function widget(): Promise<Element> {
  await waitFor(() => expect(document.querySelector("altcha-widget")).not.toBeNull());
  return document.querySelector("altcha-widget") as Element;
}

beforeEach(() => {
  actions.requestPasswordReset.mockReset();
  (globalThis as { $altcha?: unknown }).$altcha = { algorithms: new Map() };
});
afterEach(cleanup);

describe("the forgot-password form", () => {
  it("cannot be sent before the security check has been solved", async () => {
    render(<ForgotPasswordForm />);
    await widget();

    const button = screen.getByRole("button", { name: "Send the link" }) as HTMLButtonElement;

    expect(button.disabled).toBe(true);
  });

  it("can be sent once the widget reports that it is verified", async () => {
    render(<ForgotPasswordForm />);
    const element = await widget();

    act(() => {
      element.dispatchEvent(state("verified"));
    });

    const button = screen.getByRole("button", { name: "Send the link" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
  });

  it("names the field the action reads the challenge's answer from", async () => {
    render(<ForgotPasswordForm />);
    const element = await widget();

    expect(element.getAttribute("challenge")).toBe("/altcha/challenge");
    expect(element.getAttribute("name")).toBe("altcha");
  });

  it("asks for an e-mail address the browser can fill in", async () => {
    render(<ForgotPasswordForm />);
    await widget();

    const input = screen.getByLabelText("Email") as HTMLInputElement;

    expect(input.type).toBe("email");
    expect(input.autocomplete).toBe("email");
  });

  it("says the same thing whoever the address belongs to, and takes the form away", async () => {
    actions.requestPasswordReset.mockResolvedValue({ sent: true });
    render(<ForgotPasswordForm />);
    const element = await widget();
    act(() => {
      element.dispatchEvent(state("verified"));
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send the link" }));
    });

    const notice = await screen.findByRole("status");
    expect(notice.textContent).toMatch(/if that address has an account/i);
    expect(screen.queryByLabelText("Email")).toBeNull();
    // The button that was focused is gone: the message takes the focus, so it is read out.
    expect(document.activeElement).toBe(notice);
  });

  it("shows what went wrong, to a screen reader as well", async () => {
    actions.requestPasswordReset.mockResolvedValue({ error: "Enter your email address." });
    render(<ForgotPasswordForm />);
    const element = await widget();
    act(() => {
      element.dispatchEvent(state("verified"));
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send the link" }));
    });

    expect((await screen.findByRole("alert")).textContent).toBe("Enter your email address.");
  });

  it("starts on a new challenge after an attempt, because each one is good for a single try", async () => {
    actions.requestPasswordReset.mockResolvedValue({ error: "Enter your email address." });
    render(<ForgotPasswordForm />);
    const first = await widget();
    act(() => {
      first.dispatchEvent(state("verified"));
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send the link" }));
    });

    await waitFor(() => {
      const current = document.querySelector("altcha-widget");
      expect(current).not.toBeNull();
      expect(current).not.toBe(first);
    });
    const button = screen.getByRole("button", { name: "Send the link" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });
});
