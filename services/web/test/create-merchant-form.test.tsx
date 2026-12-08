// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ createMerchant: vi.fn() }));
vi.mock("../lib/merchant-actions", () => actions);

import { CreateMerchantForm } from "../app/no-merchant/create-merchant-form";

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

function nameInput(): HTMLInputElement {
  return screen.getByLabelText("Merchant name") as HTMLInputElement;
}

async function submit(name: string): Promise<void> {
  fireEvent.change(nameInput(), { target: { value: name } });
  await act(async () => {
    fireEvent.submit(nameInput().closest("form") as HTMLFormElement);
  });
}

describe("the form that creates a merchant", () => {
  it("asks for a name, labelled, of at most 200 characters", () => {
    render(<CreateMerchantForm />);

    const input = nameInput();
    expect(input.name).toBe("name");
    expect(input.required).toBe(true);
    expect(input.maxLength).toBe(200);
    expect(input.autocomplete).toBe("organization");
  });

  it("has one button that creates the merchant, and a hint that stays described", () => {
    render(<CreateMerchantForm />);

    expect(screen.getByRole("button", { name: "Create merchant" })).toBeTruthy();
    expect(nameInput().getAttribute("aria-describedby")).toContain("merchant-hint");
  });

  it("says what went wrong, marks the field, and keeps the name that was typed", async () => {
    actions.createMerchant.mockResolvedValue({
      error: "Too many attempts. Wait a minute and try again.",
      name: "Acme Coffee",
    });
    render(<CreateMerchantForm />);

    await submit("Acme Coffee");

    expect((await screen.findByRole("alert")).textContent).toContain("Wait a minute");
    expect(nameInput().getAttribute("aria-invalid")).toBe("true");
    expect(nameInput().getAttribute("aria-describedby")).toContain("merchant-error");
    expect(nameInput().getAttribute("aria-describedby")).toContain("merchant-hint");
    expect(nameInput().value).toBe("Acme Coffee");
  });
});
