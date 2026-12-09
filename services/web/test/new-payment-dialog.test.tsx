// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const action = vi.hoisted(() => ({ createPayment: vi.fn() }));
vi.mock("../lib/payment-actions", () => action);

import { NewPaymentDialog } from "../app/(app)/payments/new-payment-dialog";

const MERCHANT = "00000000-0000-4000-8000-000000000001";
const KEY = "11111111-1111-4111-8111-111111111111";
const NEW_KEY = "22222222-2222-4222-8222-222222222222";

beforeEach(() => action.createPayment.mockReset());
afterEach(cleanup);

const amountField = () => screen.getByLabelText(/amount/i) as HTMLInputElement;
const descriptionField = () => screen.getByLabelText(/description/i) as HTMLInputElement;

async function openDialog() {
  render(<NewPaymentDialog merchantId={MERCHANT} idempotencyKey={KEY} />);
  fireEvent.click(screen.getByRole("button", { name: "New payment" }));
  await screen.findByRole("dialog");
}

function submitButton(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]');
  if (button === null) {
    throw new Error("no submit button in the dialog");
  }
  return button;
}

async function fillAndSubmit(amount = "10.50", description = "Order 42") {
  fireEvent.change(amountField(), { target: { value: amount } });
  fireEvent.change(descriptionField(), { target: { value: description } });
  await act(async () => {
    fireEvent.click(submitButton());
  });
}

const sent = (call: number) => action.createPayment.mock.calls[call]?.[2] as FormData;

describe("NewPaymentDialog", () => {
  it("opens with the amount in euros and a description, and sends them with the merchant and key", async () => {
    action.createPayment.mockResolvedValue({});
    await openDialog();

    await fillAndSubmit();

    expect(action.createPayment.mock.calls[0]?.[0]).toBe(MERCHANT);
    expect(sent(0).get("amount")).toBe("10.50");
    expect(sent(0).get("description")).toBe("Order 42");
    expect(sent(0).get("key")).toBe(KEY);
    expect(screen.getByText(/EUR/)).toBeDefined();
  });

  it("keeps what was typed after a refusal, and announces it", async () => {
    action.createPayment.mockResolvedValue({
      error: "Check the amount.",
      key: KEY,
      field: "amount",
    });
    await openDialog();

    await fillAndSubmit("abc", "Order 42");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Check the amount/);
    expect(amountField().value).toBe("abc");
    expect(descriptionField().value).toBe("Order 42");
    expect(amountField().getAttribute("aria-invalid")).toBe("true");
    expect(descriptionField().getAttribute("aria-invalid")).toBe("false");
    expect(amountField().getAttribute("aria-describedby")).toBe(alert.id);
  });

  it("marks the description when that is what was refused", async () => {
    action.createPayment.mockResolvedValue({
      error: "Enter a description.",
      key: KEY,
      field: "description",
    });
    await openDialog();

    await fillAndSubmit();

    await screen.findByRole("alert");
    expect(descriptionField().getAttribute("aria-invalid")).toBe("true");
  });

  it("sends a new key after the old one was spent", async () => {
    action.createPayment.mockResolvedValueOnce({ error: "Refused.", key: NEW_KEY });
    action.createPayment.mockResolvedValueOnce({});
    await openDialog();
    await fillAndSubmit();

    await act(async () => {
      fireEvent.click(submitButton());
    });

    expect(sent(0).get("key")).toBe(KEY);
    expect(sent(1).get("key")).toBe(NEW_KEY);
  });

  it("locks the fields when a payment may exist, so only the identical request can be sent again", async () => {
    action.createPayment.mockResolvedValue({ error: "Not confirmed.", key: KEY, locked: true });
    await openDialog();
    await fillAndSubmit();

    await screen.findByRole("alert");

    expect(amountField().readOnly).toBe(true);
    expect(descriptionField().readOnly).toBe(true);
    expect(screen.getByText(/locked to the request/i)).toBeDefined();
  });

  it("puts the cursor in the field that was refused", async () => {
    action.createPayment.mockResolvedValue({
      error: "Check the amount.",
      key: KEY,
      field: "amount",
    });
    await openDialog();
    descriptionField().focus();

    await fillAndSubmit("abc");

    await screen.findByRole("alert");
    expect(document.activeElement).toBe(amountField());
  });

  it("sends the same key and the same fields again after a lock", async () => {
    action.createPayment.mockResolvedValue({ error: "Not confirmed.", key: KEY, locked: true });
    await openDialog();
    await fillAndSubmit("10.50", "Order 42");
    await screen.findByRole("alert");

    await act(async () => {
      fireEvent.click(submitButton());
    });

    expect(sent(1).get("key")).toBe(KEY);
    expect(sent(1).get("amount")).toBe("10.50");
    expect(sent(1).get("description")).toBe("Order 42");
  });

  it("cannot be edited while the request is out", async () => {
    let finish: (state: object) => void = () => {};
    action.createPayment.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await openDialog();
    await fillAndSubmit();

    expect(amountField().readOnly).toBe(true);
    expect(descriptionField().readOnly).toBe(true);
    await act(async () => finish({}));
  });

  it("cannot be sent twice while the request is out", async () => {
    let finish: (state: object) => void = () => {};
    action.createPayment.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await openDialog();

    await fillAndSubmit();

    expect(submitButton().disabled).toBe(true);
    expect(submitButton().textContent).toMatch(/Creating/);
    await act(async () => finish({}));
  });

  it("starts from a clean form each time it is opened", async () => {
    action.createPayment.mockResolvedValue({ error: "Refused.", key: KEY });
    await openDialog();
    await fillAndSubmit("abc");
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(screen.getByRole("button", { name: "New payment" }));
    await screen.findByRole("dialog");

    expect(amountField().value).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
