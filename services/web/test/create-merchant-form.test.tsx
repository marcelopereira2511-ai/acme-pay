// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/merchant-actions", () => ({ createMerchant: vi.fn() }));

import { CreateMerchantForm } from "../app/no-merchant/create-merchant-form";

afterEach(cleanup);

describe("the form that creates a merchant", () => {
  it("asks for a name, labelled, of at most 200 characters", () => {
    render(<CreateMerchantForm />);

    const input = screen.getByLabelText("Merchant name") as HTMLInputElement;
    expect(input.name).toBe("name");
    expect(input.required).toBe(true);
    expect(input.maxLength).toBe(200);
    expect(input.autocomplete).toBe("organization");
  });

  it("has one button that creates the merchant", () => {
    render(<CreateMerchantForm />);

    expect(screen.getByRole("button", { name: "Create merchant" })).toBeTruthy();
  });
});
