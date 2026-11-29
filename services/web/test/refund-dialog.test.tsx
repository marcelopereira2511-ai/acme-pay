// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const action = vi.hoisted(() => ({ refundPayment: vi.fn() }));
vi.mock("../lib/refund-actions", () => action);

import { RefundDialog } from "../app/(app)/payments/[id]/refund-dialog";

const KEY = "11111111-1111-4111-8111-111111111111";
const NEW_KEY = "22222222-2222-4222-8222-222222222222";

function renderDialog() {
  render(
    <RefundDialog
      paymentId="33333333-3333-4333-8333-333333333333"
      currency="EUR"
      leftToRefund="€42.00"
      startingAmount="42.00"
      idempotencyKey={KEY}
    />,
  );
}

const amountField = () => screen.getByLabelText(/amount/i) as HTMLInputElement;
const reasonField = () => screen.getByLabelText(/reason/i) as HTMLSelectElement;
const dialog = () => screen.queryByRole("dialog");

async function openDialog() {
  fireEvent.click(screen.getByRole("button", { name: "Refund" }));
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

/** What the form sent to the server action on its nth call. */
function sent(call: number): FormData {
  return action.refundPayment.mock.calls[call]?.[2] as FormData;
}

beforeEach(() => {
  action.refundPayment.mockReset();
});
afterEach(cleanup);

describe("the refund dialog", () => {
  it("opens with the whole remainder and says what is left", async () => {
    renderDialog();

    await openDialog();

    expect(amountField().value).toBe("42.00");
    expect(screen.getByText(/€42\.00 is left to refund/)).toBeDefined();
    expect(sent.length).toBeDefined();
  });

  it("keeps what was typed after a failed attempt, instead of going back to the whole remainder", async () => {
    action.refundPayment.mockResolvedValue({
      error: "Too many attempts. Wait a minute.",
      key: KEY,
    });
    renderDialog();
    await openDialog();
    fireEvent.change(amountField(), { target: { value: "5.00" } });
    fireEvent.change(reasonField(), { target: { value: "duplicate" } });

    await submit();

    await screen.findByRole("alert");
    expect(amountField().value).toBe("5.00");
    expect(reasonField().value).toBe("duplicate");
  });

  it("sends the same typed amount again on a second try, not the starting one", async () => {
    action.refundPayment.mockResolvedValue({ error: "Too many attempts.", key: KEY });
    renderDialog();
    await openDialog();
    fireEvent.change(amountField(), { target: { value: "5.00" } });

    await submit();
    await screen.findByRole("alert");
    await submit();

    await waitFor(() => expect(action.refundPayment).toHaveBeenCalledTimes(2));
    expect(sent(1).get("amount")).toBe("5.00");
  });

  it("sends the key the form was given", async () => {
    action.refundPayment.mockResolvedValue({ done: true });
    renderDialog();
    await openDialog();

    await submit();

    await waitFor(() => expect(action.refundPayment).toHaveBeenCalled());
    expect(sent(0).get("key")).toBe(KEY);
    expect(sent(0).get("amount")).toBe("42.00");
  });

  it("takes the new key the server hands back when the old one is spent", async () => {
    action.refundPayment.mockResolvedValue({
      error: "The payment provider refused.",
      key: NEW_KEY,
    });
    renderDialog();
    await openDialog();

    await submit();
    await screen.findByRole("alert");
    await submit();

    await waitFor(() => expect(action.refundPayment).toHaveBeenCalledTimes(2));
    expect(sent(0).get("key")).toBe(KEY);
    expect(sent(1).get("key")).toBe(NEW_KEY);
  });

  describe("when a refund may already exist", () => {
    const unconfirmed = { error: "Could not be confirmed.", key: KEY, locked: true };

    it("locks the amount and the reason", async () => {
      action.refundPayment.mockResolvedValue(unconfirmed);
      renderDialog();
      await openDialog();

      await submit();
      await screen.findByRole("alert");

      expect(amountField().readOnly).toBe(true);
      expect(reasonField().disabled).toBe(true);
    });

    it("sends the identical request again, reason included", async () => {
      action.refundPayment.mockResolvedValue(unconfirmed);
      renderDialog();
      await openDialog();
      fireEvent.change(amountField(), { target: { value: "5.00" } });
      fireEvent.change(reasonField(), { target: { value: "fraudulent" } });

      await submit();
      await screen.findByRole("alert");
      await submit();

      await waitFor(() => expect(action.refundPayment).toHaveBeenCalledTimes(2));
      expect(sent(1).get("amount")).toBe("5.00");
      expect(sent(1).get("reason")).toBe("fraudulent");
      expect(sent(1).get("key")).toBe(KEY);
    });
  });

  it("marks the amount, and only the amount, when the message is about it", async () => {
    action.refundPayment.mockResolvedValue({
      error: "Enter an amount.",
      key: KEY,
      invalidAmount: true,
    });
    renderDialog();
    await openDialog();

    await submit();
    const alert = await screen.findByRole("alert");

    expect(amountField().getAttribute("aria-invalid")).toBe("true");
    expect(amountField().getAttribute("aria-describedby")).toBe(alert.id);
  });

  it("does not mark the amount for a message about something else", async () => {
    action.refundPayment.mockResolvedValue({ error: "The provider is down.", key: KEY });
    renderDialog();
    await openDialog();

    await submit();
    await screen.findByRole("alert");

    expect(amountField().getAttribute("aria-invalid")).toBe("false");
    expect(amountField().getAttribute("aria-describedby")).toBeNull();
  });

  describe("closing", () => {
    it("closes when the refund is made", async () => {
      action.refundPayment.mockResolvedValue({ done: true });
      renderDialog();
      await openDialog();

      await submit();

      await waitFor(() => expect(dialog()).toBeNull());
    });

    it("closes again after a second refund, which was the case that used to stay open", async () => {
      action.refundPayment.mockResolvedValue({ done: true });
      renderDialog();

      await openDialog();
      await submit();
      await waitFor(() => expect(dialog()).toBeNull());

      await openDialog();
      await submit();
      await waitFor(() => expect(dialog()).toBeNull());
      expect(action.refundPayment).toHaveBeenCalledTimes(2);
    });

    it("starts clean every time it opens: no old error, no old amount, the key it was given", async () => {
      action.refundPayment.mockResolvedValue({
        error: "The payment provider refused.",
        key: NEW_KEY,
      });
      renderDialog();
      await openDialog();
      fireEvent.change(amountField(), { target: { value: "5.00" } });
      await submit();
      await screen.findByRole("alert");

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(dialog()).toBeNull());
      action.refundPayment.mockResolvedValue({ done: true });
      await openDialog();

      expect(screen.queryByRole("alert")).toBeNull();
      expect(amountField().value).toBe("42.00");
      await submit();
      await waitFor(() => expect(action.refundPayment).toHaveBeenCalledTimes(2));
      expect(sent(1).get("key")).toBe(KEY);
    });

    it("stays open while the request is out, whatever is pressed", async () => {
      let finish: (state: { done: true }) => void = () => {};
      action.refundPayment.mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      renderDialog();
      await openDialog();

      await submit();
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

      expect(dialog()).not.toBeNull();
      expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(
        true,
      );
      expect(submitButton().disabled).toBe(true);
      await act(async () => {
        finish({ done: true });
      });
      await waitFor(() => expect(dialog()).toBeNull());
    });
  });
});
