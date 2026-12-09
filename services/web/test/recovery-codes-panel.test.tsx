// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ createRecoveryCodes: vi.fn() }));
vi.mock("../lib/recovery-actions", () => actions);

import { RecoveryCodesPanel } from "../app/(account)/account/recovery-codes/recovery-codes-panel";

const CODES = ["ABCD-EFGH-JKLM-NPQR", "ST2U-VWXY-Z234-5678"];

beforeEach(() => {
  actions.createRecoveryCodes.mockReset();
});
afterEach(cleanup);

async function press(name: string | RegExp): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

describe("RecoveryCodesPanel", () => {
  it("says there are none, and offers to make them", () => {
    render(<RecoveryCodesPanel remaining={0} createdAt={null} welcome={false} />);

    expect(screen.getByText(/no recovery codes/i)).toBeDefined();
    expect(screen.getByRole("button", { name: "Create recovery codes" })).toBeDefined();
  });

  it("says how many are left, and warns that a new set replaces them", () => {
    render(
      <RecoveryCodesPanel remaining={7} createdAt="2026-12-09T10:00:00.000Z" welcome={false} />,
    );

    expect(screen.getByText(/7 recovery codes/i)).toBeDefined();
    expect(screen.getByText(/replaces/i)).toBeDefined();
    expect(screen.getByRole("button", { name: "Replace my recovery codes" })).toBeDefined();
  });

  it("shows the codes once they are made, with the warning that this is the only time", async () => {
    actions.createRecoveryCodes.mockResolvedValue({ codes: CODES });
    render(<RecoveryCodesPanel remaining={0} createdAt={null} welcome={false} />);

    await press("Create recovery codes");

    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(CODES.length));
    expect(screen.getByText("ABCD-EFGH-JKLM-NPQR")).toBeDefined();
    expect(screen.getByText(/only time/i)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Create recovery codes" })).toBeNull();
  });

  it("copies every code, one to a line", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    actions.createRecoveryCodes.mockResolvedValue({ codes: CODES });
    render(<RecoveryCodesPanel remaining={0} createdAt={null} welcome={false} />);
    await press("Create recovery codes");

    await press("Copy the codes");

    expect(writeText).toHaveBeenCalledWith(CODES.join("\n"));
    expect(await screen.findByText("Copied")).toBeDefined();
  });

  it("moves focus to the warning when the codes appear, so the person is not left on nothing", async () => {
    actions.createRecoveryCodes.mockResolvedValue({ codes: CODES });
    render(<RecoveryCodesPanel remaining={0} createdAt={null} welcome={false} />);

    await press("Create recovery codes");

    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/only time/i));
  });

  it("says so when the codes could not be copied, instead of seeming to do nothing", async () => {
    const writeText = vi.fn(async () => {
      throw new Error("denied");
    });
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    actions.createRecoveryCodes.mockResolvedValue({ codes: CODES });
    render(<RecoveryCodesPanel remaining={0} createdAt={null} welcome={false} />);
    await press("Create recovery codes");

    await press("Copy the codes");

    expect(await screen.findByText(/Could not copy/)).toBeDefined();
  });

  it("announces a refusal", async () => {
    actions.createRecoveryCodes.mockResolvedValue({ error: "Too many attempts. Wait a minute." });
    render(<RecoveryCodesPanel remaining={0} createdAt={null} welcome={false} />);

    await press("Create recovery codes");

    expect((await screen.findByRole("alert")).textContent).toMatch(/Too many attempts/);
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  });

  it("right after the app is set up, says so and offers the way on", () => {
    render(<RecoveryCodesPanel remaining={0} createdAt={null} welcome />);

    expect(screen.getByText(/authenticator app is set up/i)).toBeDefined();
    expect(screen.getByRole("link", { name: /skip for now/i }).getAttribute("href")).toBe(
      "/payments",
    );
  });

  it("cannot be pressed twice while it is working", async () => {
    let finish: (state: object) => void = () => {};
    actions.createRecoveryCodes.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<RecoveryCodesPanel remaining={0} createdAt={null} welcome={false} />);

    await press("Create recovery codes");

    expect((screen.getByRole("button", { name: "Creating…" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await act(async () => finish({ codes: CODES }));
  });
});
