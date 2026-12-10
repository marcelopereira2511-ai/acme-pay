// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const action = vi.hoisted(() => ({ createPayout: vi.fn() }));
vi.mock("../lib/payout-actions", () => action);

import { PayoutDialog } from "../app/(app)/balance/payout-dialog";
import { Announcer } from "../components/ui/Announcer";

const MERCHANT = "00000000-0000-4000-8000-000000000001";
const KEY = "11111111-1111-4111-8111-111111111111";
const NEW_KEY = "22222222-2222-4222-8222-222222222222";

beforeEach(() => action.createPayout.mockReset());
afterEach(cleanup);

const amountField = () => screen.getByLabelText(/amount/i) as HTMLInputElement;

async function openDialog() {
  render(<PayoutDialog merchantId={MERCHANT} idempotencyKey={KEY} />);
  fireEvent.click(screen.getByRole("button", { name: "Pay out" }));
  await screen.findByRole("dialog");
}

function submitButton(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]');
  if (button === null) {
    throw new Error("no submit button in the dialog");
  }
  return button;
}

async function fillAndSubmit(amount = "10.50") {
  fireEvent.change(amountField(), { target: { value: amount } });
  await act(async () => {
    fireEvent.click(submitButton());
  });
}

const sent = (call: number) => action.createPayout.mock.calls[call]?.[2] as FormData;

describe("PayoutDialog", () => {
  it("says what a payout is here: simulated, and behind a code", async () => {
    await openDialog();

    expect(screen.getByRole("dialog").textContent).toMatch(/simulated/i);
    expect(screen.getByRole("dialog").textContent).toMatch(/authenticator/i);
  });

  it("sends the amount, with the merchant and the key", async () => {
    action.createPayout.mockResolvedValue({});
    await openDialog();

    await fillAndSubmit();

    expect(action.createPayout.mock.calls[0]?.[0]).toBe(MERCHANT);
    expect(sent(0).get("amount")).toBe("10.50");
    expect(sent(0).get("key")).toBe(KEY);
    expect(screen.getByText(/EUR/)).toBeDefined();
  });

  it("closes when the payout was made", async () => {
    action.createPayout.mockResolvedValue({ done: true });
    await openDialog();

    await fillAndSubmit();

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps what was typed after a refusal, announces it, and marks the amount", async () => {
    action.createPayout.mockResolvedValue({
      error: "More than the balance.",
      key: KEY,
      invalidAmount: true,
    });
    await openDialog();

    await fillAndSubmit("abc");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/More than the balance/);
    expect(amountField().value).toBe("abc");
    expect(amountField().getAttribute("aria-invalid")).toBe("true");
    expect(amountField().getAttribute("aria-describedby")).toBe(alert.id);
    expect(document.activeElement).toBe(amountField());
  });

  it("sends a new key after the old one was spent", async () => {
    action.createPayout.mockResolvedValueOnce({ error: "Refused.", key: NEW_KEY });
    action.createPayout.mockResolvedValueOnce({});
    await openDialog();
    await fillAndSubmit();

    await act(async () => {
      fireEvent.click(submitButton());
    });

    expect(sent(0).get("key")).toBe(KEY);
    expect(sent(1).get("key")).toBe(NEW_KEY);
  });

  it("locks the amount when a payout may exist, and sends the identical request again", async () => {
    action.createPayout.mockResolvedValue({ error: "Not confirmed.", key: KEY, locked: true });
    await openDialog();
    await fillAndSubmit("10.50");
    await screen.findByRole("alert");

    expect(amountField().readOnly).toBe(true);
    expect(screen.getByText(/locked to the request/i)).toBeDefined();
    await act(async () => {
      fireEvent.click(submitButton());
    });

    expect(sent(1).get("key")).toBe(KEY);
    expect(sent(1).get("amount")).toBe("10.50");
  });

  it("cannot be edited or sent twice while the request is out", async () => {
    let finish: (state: object) => void = () => {};
    action.createPayout.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await openDialog();

    await fillAndSubmit();

    expect(amountField().readOnly).toBe(true);
    // Busy, not off: an off button would drop the keyboard focus.
    expect(submitButton().getAttribute("aria-disabled")).toBe("true");
    expect(submitButton().disabled).toBe(false);
    expect(submitButton().textContent).toMatch(/Paying out/);

    await act(async () => {
      fireEvent.click(submitButton());
    });
    await act(async () => finish({}));
    // A second press is turned away, not queued behind the first: React would send it afterwards.
    expect(action.createPayout).toHaveBeenCalledTimes(1);
  });

  it("keeps the focus on the button that was pressed while the request is out", async () => {
    let finish: (state: object) => void = () => {};
    action.createPayout.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await openDialog();
    submitButton().focus();

    await fillAndSubmit();

    expect(document.activeElement).toBe(submitButton());
    // A request left pending would hang the transitions of the tests that follow.
    await act(async () => finish({}));
  });

  it("says in the page's live region that the payout was made", async () => {
    action.createPayout.mockResolvedValue({ done: true });
    render(
      <Announcer>
        <PayoutDialog merchantId={MERCHANT} idempotencyKey={KEY} />
      </Announcer>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Pay out" }));
    await screen.findByRole("dialog");

    await fillAndSubmit();

    // Outside the dialog, which hides the page while it is open and has just gone.
    expect(document.querySelector('[role="status"]')?.textContent).toMatch(/Payout made/);
  });

  it("starts from a clean form each time it is opened", async () => {
    action.createPayout.mockResolvedValue({ error: "Refused.", key: KEY });
    await openDialog();
    await fillAndSubmit("abc");
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(screen.getByRole("button", { name: "Pay out" }));
    await screen.findByRole("dialog");

    expect(amountField().value).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
