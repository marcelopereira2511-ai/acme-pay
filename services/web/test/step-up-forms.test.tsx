// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ startEnrolment: vi.fn(), verifyCode: vi.fn() }));
vi.mock("../lib/step-up-actions", () => actions);

import { CodeForm, Enrolment } from "../app/(auth)/step-up/step-up-forms";

const FACTOR = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  actions.startEnrolment.mockReset();
  actions.verifyCode.mockReset();
});
afterEach(cleanup);

describe("CodeForm", () => {
  it("asks for the code, and sends it with the factor and where to go next", async () => {
    actions.verifyCode.mockResolvedValue({});
    render(<CodeForm factorId={FACTOR} next="/payments/abc" autoFocus />);

    fireEvent.change(screen.getByLabelText("6-digit code"), { target: { value: "123456" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    });

    await waitFor(() => expect(actions.verifyCode).toHaveBeenCalled());
    const sent = actions.verifyCode.mock.calls[0]?.[1] as FormData;
    expect(sent.get("code")).toBe("123456");
    expect(sent.get("factorId")).toBe(FACTOR);
    expect(sent.get("next")).toBe("/payments/abc");
  });

  it("announces a wrong code and ties the message to the field", async () => {
    actions.verifyCode.mockResolvedValue({ error: "That code did not match." });
    render(<CodeForm factorId={FACTOR} next="/payments" autoFocus />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    });

    const alert = await screen.findByRole("alert");
    const field = screen.getByLabelText("6-digit code");
    expect(alert.textContent).toMatch(/did not match/);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toBe(alert.id);
  });

  it("puts the cursor in the field when asked to, and leaves it alone when not", () => {
    const { unmount } = render(<CodeForm factorId={FACTOR} next="/payments" autoFocus />);
    expect(document.activeElement).toBe(screen.getByLabelText("6-digit code"));
    unmount();

    render(<CodeForm factorId={FACTOR} next="/payments" autoFocus={false} />);
    expect(document.activeElement).not.toBe(screen.getByLabelText("6-digit code"));
  });
});

describe("Enrolment", () => {
  const enrolled = {
    factorId: FACTOR,
    qrCode: "data:image/svg+xml;utf8,<svg/>",
    secret: "JBSWY3DPEHPK3PXP",
  };

  async function start() {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Set up two-factor authentication" }));
    });
  }

  it("starts with nothing but the button", () => {
    render(<Enrolment next="/payments" />);

    expect(screen.getByRole("button", { name: /set up two-factor/i })).toBeDefined();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("shows the QR code and the key, then asks for the first code", async () => {
    actions.startEnrolment.mockResolvedValue(enrolled);
    render(<Enrolment next="/payments" />);

    await start();

    const picture = await screen.findByRole("img", { name: /QR code/i });
    expect(picture.getAttribute("src")).toBe(enrolled.qrCode);
    expect(screen.getByText("JBSWY3DPEHPK3PXP")).toBeDefined();
    expect(screen.getByLabelText("6-digit code")).toBeDefined();
  });

  it("does not take the cursor past the QR code and the key", async () => {
    actions.startEnrolment.mockResolvedValue(enrolled);
    render(<Enrolment next="/payments" />);

    await start();
    await screen.findByRole("img", { name: /QR code/i });

    expect(document.activeElement).not.toBe(screen.getByLabelText("6-digit code"));
  });

  it("shows why it could not start, and no secret", async () => {
    actions.startEnrolment.mockResolvedValue({ error: "Two-factor setup is not available." });
    render(<Enrolment next="/payments" />);

    await start();

    expect((await screen.findByRole("alert")).textContent).toMatch(/not available/);
    expect(screen.queryByRole("img")).toBeNull();
  });
});
