// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: "a" }));
const actions = vi.hoisted(() => ({
  markNotificationRead: vi.fn(),
  markAllNotificationsRead: vi.fn(),
}));
vi.mock("../lib/notification-actions", () => actions);

import { MarkAllButton } from "../app/(app)/notifications/mark-read-buttons";
import { NotificationsStatus } from "../app/(app)/notifications/notifications-status";
import { NotificationsTable } from "../app/(app)/notifications/notifications-table";
import type { Notification } from "../lib/api/types";

const MERCHANT = "00000000-0000-4000-8000-000000000001";
const ENDPOINT = "c0a80001-1111-4111-8111-aaaaaaaaaa01";
const UNREAD: Notification = {
  id: "104",
  kind: "review.opened",
  ref: "5b1c0d2e-7a41-4c3b-9f10-2d6e8a4b7c01",
  created_at: "2026-12-09T10:00:00.000Z",
  read_at: null,
};
const READ: Notification = {
  id: "103",
  kind: "delivery.failed",
  ref: ENDPOINT,
  created_at: "2026-12-08T10:00:00.000Z",
  read_at: "2026-12-08T11:00:00.000Z",
};
const STRANGE: Notification = {
  id: "102",
  kind: "<img src=x onerror=alert(1)>",
  ref: "<script>",
  created_at: "2026-12-07T10:00:00.000Z",
  read_at: "2026-12-07T11:00:00.000Z",
};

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
  actions.markNotificationRead.mockReset().mockResolvedValue({ done: true });
  actions.markAllNotificationsRead.mockReset().mockResolvedValue({ done: true });
});
afterEach(cleanup);

function renderTable(notifications = [UNREAD, READ, STRANGE]) {
  return render(
    <NotificationsStatus>
      <NotificationsTable notifications={notifications} merchantId={MERCHANT} />
    </NotificationsStatus>,
  );
}

describe("the list of notifications", () => {
  it("words each in its own language and links to what it is about", () => {
    renderTable();

    const review = screen.getByRole("link", { name: /failed here was paid at the provider/i });
    expect(review.getAttribute("href")).toBe("/reviews");
    const delivery = screen.getByRole("link", { name: /webhook endpoints failed/i });
    expect(delivery.getAttribute("href")).toBe(`/endpoints/${ENDPOINT}`);
  });

  it("says what it does not know plainly, as text, never as markup, and with no link", () => {
    renderTable();

    expect(screen.getByText(/does not describe yet/i)).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
    expect(document.body.textContent).not.toContain("<script>");
  });

  it("says which are unread and which are read, in words", () => {
    renderTable();

    expect(screen.getAllByText("Unread")).toHaveLength(1);
    expect(screen.getAllByText("Read")).toHaveLength(2);
  });

  it("offers marking read for an unread one only, and says so when it is done", async () => {
    renderTable();

    expect(screen.getAllByRole("button", { name: /mark as read/i })).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("button", { name: /mark as read: a payment that failed here/i }),
    );

    await waitFor(() => expect(actions.markNotificationRead).toHaveBeenCalledWith(MERCHANT, "104"));
    await waitFor(() => expect(liveRegion().textContent).toMatch(/marked as read/i));
  });

  it("sends once for a double click, with the button busy and not off", async () => {
    const answer = deferred<{ done: boolean }>();
    actions.markNotificationRead.mockReturnValue(answer.promise);
    renderTable();
    const button = screen.getByRole("button", {
      name: /mark as read: a payment that failed here/i,
    });

    fireEvent.click(button);
    fireEvent.click(button);

    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("true"));
    expect(actions.markNotificationRead).toHaveBeenCalledTimes(1);
    expect((button as HTMLButtonElement).disabled).toBe(false);
    await act(async () => answer.settle({ done: true }));
  });

  it("says what was refused, under the row", async () => {
    actions.markNotificationRead.mockResolvedValue({
      error: "The request could not be completed. Try again.",
    });
    renderTable();

    fireEvent.click(
      screen.getByRole("button", { name: /mark as read: a payment that failed here/i }),
    );

    expect((await screen.findByRole("alert")).textContent).toMatch(/try again/i);
  });
});

describe("marking all read", () => {
  function renderAll(unread: number) {
    return render(
      <NotificationsStatus>
        <MarkAllButton merchantId={MERCHANT} unread={unread} />
      </NotificationsStatus>,
    );
  }

  it("marks every one read and says so", async () => {
    renderAll(2);

    fireEvent.click(screen.getByRole("button", { name: "Mark all as read" }));

    await waitFor(() => expect(actions.markAllNotificationsRead).toHaveBeenCalledWith(MERCHANT));
    await waitFor(() => expect(liveRegion().textContent).toMatch(/all notifications marked/i));
  });

  it("with nothing unread it is not available, and asks nothing", () => {
    renderAll(0);

    const button = screen.getByRole("button", { name: "Mark all as read" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);

    expect(actions.markAllNotificationsRead).not.toHaveBeenCalled();
  });
});
