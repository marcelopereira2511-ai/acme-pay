// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ retryWebhook: vi.fn() }));
vi.mock("../lib/webhook-actions", () => actions);

import { INBOX_TABLE_ID, InboxStatus } from "../app/(app)/inbox/inbox-status";
import { InboxTable } from "../app/(app)/inbox/inbox-table";
import type { InboxEvent } from "../lib/api/types";

const MERCHANT = "00000000-0000-4000-8000-000000000001";

function event(overrides: Partial<InboxEvent>): InboxEvent {
  return {
    id: "1",
    provider_event_id: "evt_1AbcdefghijKLM",
    event_type: "checkout.session.completed",
    status: "processed",
    outcome: "applied",
    attempts: 1,
    duplicate_count: 0,
    payment_id: null,
    provider_created_at: "2026-12-09T10:00:00.000Z",
    received_at: "2026-12-09T10:00:00.000Z",
    processed_at: "2026-12-09T10:00:01.000Z",
    ...overrides,
  };
}

const FAILED = event({ id: "7", status: "failed", outcome: null, attempts: 5 });
const WAITING = event({ id: "8", status: "received", outcome: null, attempts: 0 });
const DONE = event({ id: "9" });

function renderTable(
  viewerRole: Parameters<typeof InboxTable>[0]["viewerRole"],
  events = [FAILED, WAITING, DONE],
) {
  return render(
    <InboxStatus>
      <InboxTable events={events} merchantId={MERCHANT} viewerRole={viewerRole} />
    </InboxStatus>,
  );
}

/** The live region, apart from the status pills, which are also `status` elements. */
function liveRegion(): HTMLElement {
  const region = screen.getAllByRole("status").find((element) => element.tagName === "P");
  if (region === undefined) {
    throw new Error("no live region");
  }
  return region;
}

function deferred<T>() {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

beforeEach(() => {
  actions.retryWebhook.mockReset().mockResolvedValue({});
});
afterEach(cleanup);

describe("who is offered to retry what", () => {
  it.each(["owner", "admin"] as const)("%s sees one button, on the failed event only", (role) => {
    renderTable(role);

    expect(screen.getAllByRole("button", { name: /^retry/i })).toHaveLength(1);
  });

  it.each(["developer", "analyst", "support"] as const)("%s is offered nothing", (role) => {
    renderTable(role);

    expect(screen.queryByRole("button", { name: /^retry/i })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: /actions/i })).toBeNull();
  });

  it("the button's name starts with its visible text and says which event", () => {
    renderTable("owner");

    const button = screen.getByRole("button", { name: /^retry/i });
    expect(button.textContent).toBe("Retry");
    expect(button.getAttribute("aria-label")).toBe("Retry event evt_1Abcde");
  });
});

describe("sending a failed event back", () => {
  it("asks the action for this merchant and this event, once", async () => {
    renderTable("owner");

    fireEvent.click(screen.getByRole("button", { name: /^retry/i }));

    await waitFor(() => expect(actions.retryWebhook).toHaveBeenCalledTimes(1));
    expect(actions.retryWebhook).toHaveBeenCalledWith(MERCHANT, "7");
  });

  it("cannot be sent twice while the first is out, and keeps the focus meanwhile", async () => {
    const pending = deferred<object>();
    actions.retryWebhook.mockReturnValue(pending.promise);
    renderTable("owner");

    const button = screen.getByRole("button", { name: /^retry/i });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("true"));
    fireEvent.click(button);

    expect(actions.retryWebhook).toHaveBeenCalledTimes(1);
    expect(button.textContent).toBe("Retrying…");
    // Busy, not off: a disabled button drops the keyboard focus.
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(button);
    await act(async () => pending.settle({}));
    // React queues a second action behind the first: without the guard it would run now.
    expect(actions.retryWebhook).toHaveBeenCalledTimes(1);
  });

  it("shows a refusal under the button, and says it once", async () => {
    actions.retryWebhook.mockResolvedValue({ error: "Too many attempts. Wait a minute." });
    renderTable("owner");

    fireEvent.click(screen.getByRole("button", { name: /^retry/i }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/wait a minute/i);
    expect(liveRegion().textContent).toBe("");
  });

  // The answer can reach the page together with the refreshed tree, so that the button is gone
  // before its own code runs again: what it does afterwards must not need the button to be there.
  function buttonGoesBeforeTheAnswer(answer: object) {
    const view = render(
      <InboxStatus>
        <InboxTable events={[FAILED]} merchantId={MERCHANT} viewerRole="owner" />
      </InboxStatus>,
    );
    actions.retryWebhook.mockImplementation(async () => {
      view.rerender(
        <InboxStatus>
          <InboxTable
            events={[{ ...FAILED, status: "received" }]}
            merchantId={MERCHANT}
            viewerRole="owner"
          />
        </InboxStatus>,
      );
      return answer;
    });
  }

  it("says it was done and gives the focus to the table, even when the button is already gone", async () => {
    buttonGoesBeforeTheAnswer({ done: true });

    fireEvent.click(screen.getByRole("button", { name: /^retry/i }));

    await waitFor(() => expect(liveRegion().textContent).toMatch(/evt_1Abcde.*sent back/i));
    expect(document.activeElement?.id).toBe(INBOX_TABLE_ID);
  });

  it("says a stale answer too, when the button is already gone", async () => {
    buttonGoesBeforeTheAnswer({ error: "This event is no longer failed.", stale: true });

    fireEvent.click(screen.getByRole("button", { name: /^retry/i }));

    await waitFor(() => expect(liveRegion().textContent).toMatch(/no longer failed/i));
    expect(document.activeElement?.id).toBe(INBOX_TABLE_ID);
  });
});
