// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The widget itself is third-party code that needs a real browser. What is tested
// here is what this app does around it: it waits for the widget, shows it, and
// keeps the sign-in button off until a challenge has been solved.
vi.mock("altcha/external", () => ({}));
vi.mock("altcha/altcha.css", () => ({}));
vi.mock("next/link", () => ({ default: "a" }));

const actions = vi.hoisted(() => ({ signIn: vi.fn() }));
vi.mock("../lib/actions", () => actions);

import { LoginForm } from "../app/(auth)/login/login-form";

function state(name: string) {
  return new CustomEvent("statechange", { detail: { state: name } });
}

async function widget(): Promise<Element> {
  await waitFor(() => expect(document.querySelector("altcha-widget")).not.toBeNull());
  return document.querySelector("altcha-widget") as Element;
}

beforeEach(() => {
  actions.signIn.mockReset();
  (globalThis as { $altcha?: unknown }).$altcha = { algorithms: new Map() };
});
afterEach(cleanup);

describe("the sign-in form's security check", () => {
  it("cannot be submitted before the check has been solved", async () => {
    render(<LoginForm preview={false} />);
    await widget();

    const button = screen.getByRole("button", { name: "Sign in" }) as HTMLButtonElement;

    expect(button.disabled).toBe(true);
  });

  it("can be submitted once the widget reports that it is verified", async () => {
    render(<LoginForm preview={false} />);
    const element = await widget();

    act(() => {
      element.dispatchEvent(state("verified"));
    });

    const button = screen.getByRole("button", { name: "Sign in" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
  });

  it("goes back to waiting if the challenge expires or fails", async () => {
    render(<LoginForm preview={false} />);
    const element = await widget();
    act(() => {
      element.dispatchEvent(state("verified"));
    });

    act(() => {
      element.dispatchEvent(state("expired"));
    });

    const button = screen.getByRole("button", { name: "Sign in" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("registers the worker for the algorithm the server asks for, before showing the widget", async () => {
    render(<LoginForm preview={false} />);
    await widget();

    const algorithms = (globalThis as unknown as { $altcha: { algorithms: Map<string, unknown> } })
      .$altcha.algorithms;

    expect(algorithms.has("PBKDF2/SHA-256")).toBe(true);
  });

  it("points the widget at this app's own challenge and names the field the action reads", async () => {
    render(<LoginForm preview={false} />);
    const element = await widget();

    expect(element.getAttribute("challenge")).toBe("/altcha/challenge");
    expect(element.getAttribute("name")).toBe("altcha");
  });

  it("starts on a new challenge after an attempt, because each one is good for a single try", async () => {
    actions.signIn.mockResolvedValue({ error: "Those credentials did not match." });
    render(<LoginForm preview={false} />);
    const first = await widget();
    act(() => {
      first.dispatchEvent(state("verified"));
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    });

    // The spent widget is gone and a new one has taken its place.
    await waitFor(() => {
      const current = document.querySelector("altcha-widget");
      expect(current).not.toBeNull();
      expect(current).not.toBe(first);
    });
    const button = screen.getByRole("button", { name: "Sign in" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("has no security check in the preview build, which has no sign-in", () => {
    render(<LoginForm preview />);

    expect(document.querySelector("altcha-widget")).toBeNull();
  });
});
