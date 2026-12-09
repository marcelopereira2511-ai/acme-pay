// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ acknowledgeReview: vi.fn() }));
vi.mock("../lib/review-actions", () => actions);

import { REVIEWS_TABLE_ID, ReviewsStatus } from "../app/(app)/reviews/reviews-status";
import { ReviewsTable } from "../app/(app)/reviews/reviews-table";
import type { Review } from "../lib/api/types";

const MERCHANT = "00000000-0000-4000-8000-000000000001";
const OPEN: Review = {
  payment_id: "aaaaaaaa-1111-4111-8111-111111111111",
  amount_minor: 2500,
  currency: "EUR",
  found_at: "2026-12-09T10:00:00.000Z",
  last_seen_at: "2026-12-09T11:00:00.000Z",
  acknowledged_at: null,
  note: null,
};
const DONE: Review = {
  ...OPEN,
  payment_id: "bbbbbbbb-2222-4222-8222-222222222222",
  acknowledged_at: "2026-12-09T12:00:00.000Z",
  note: "Refunded at the provider by hand. <b>x</b>",
};

function renderTable(
  viewerRole: Parameters<typeof ReviewsTable>[0]["viewerRole"],
  reviews = [OPEN, DONE],
) {
  return render(
    <ReviewsStatus>
      <ReviewsTable reviews={reviews} merchantId={MERCHANT} viewerRole={viewerRole} />
    </ReviewsStatus>,
  );
}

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
  actions.acknowledgeReview.mockReset().mockResolvedValue({});
});
afterEach(cleanup);

describe("what the table shows to whom", () => {
  it.each(["owner", "admin"] as const)(
    "%s may acknowledge an open finding, and only that one",
    (role) => {
      renderTable(role);

      expect(screen.getAllByRole("button", { name: /^acknowledge/i })).toHaveLength(1);
      expect(screen.getAllByRole("textbox", { name: /note/i })).toHaveLength(1);
    },
  );

  it.each(["analyst"] as const)("%s reads and is offered nothing to do", (role) => {
    renderTable(role);

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getAllByRole("row")).toHaveLength(3);
  });

  it("shows an acknowledged finding's note as plain text, never as markup", () => {
    renderTable("owner");

    expect(screen.getByText(/Refunded at the provider by hand/).textContent).toContain("<b>x</b>");
    expect(document.querySelector("table b")).toBeNull();
  });

  it("says the status in words and links the payment", () => {
    renderTable("owner");

    expect(screen.getByText("Open")).toBeTruthy();
    expect(screen.getByText("Acknowledged")).toBeTruthy();
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toContain(
      `/payments/${OPEN.payment_id}`,
    );
  });
});

describe("acknowledging", () => {
  async function type(text: string) {
    fireEvent.change(screen.getByRole("textbox", { name: /note/i }), { target: { value: text } });
  }

  it("sends the note for this merchant and this payment, once", async () => {
    renderTable("owner");

    await type("Refunded by hand.");
    fireEvent.click(screen.getByRole("button", { name: /^acknowledge/i }));

    await waitFor(() => expect(actions.acknowledgeReview).toHaveBeenCalledTimes(1));
    const [merchant, payment, data] = actions.acknowledgeReview.mock.calls[0] ?? [];
    expect([merchant, payment]).toEqual([MERCHANT, OPEN.payment_id]);
    expect((data as FormData).get("note")).toBe("Refunded by hand.");
  });

  it("does not send an empty note", async () => {
    renderTable("owner");

    fireEvent.click(screen.getByRole("button", { name: /^acknowledge/i }));

    expect(actions.acknowledgeReview).not.toHaveBeenCalled();
    expect((await screen.findByRole("alert")).textContent ?? "").toMatch(/note/i);
  });

  it("cannot be sent twice while the first is out, and keeps the focus meanwhile", async () => {
    const pending = deferred<object>();
    actions.acknowledgeReview.mockReturnValue(pending.promise);
    renderTable("owner");
    await type("Seen.");

    const button = screen.getByRole("button", { name: /^acknowledge/i });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("true"));
    fireEvent.click(button);

    expect(actions.acknowledgeReview).toHaveBeenCalledTimes(1);
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(button);
    await act(async () => pending.settle({}));
    expect(actions.acknowledgeReview).toHaveBeenCalledTimes(1);
  });

  it("keeps the note when it is refused, and says why under the field", async () => {
    actions.acknowledgeReview.mockResolvedValue({ error: "Too many attempts. Wait a minute." });
    renderTable("owner");
    await type("Seen.");

    fireEvent.click(screen.getByRole("button", { name: /^acknowledge/i }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/wait a minute/i);
    expect((screen.getByRole("textbox", { name: /note/i }) as HTMLTextAreaElement).value).toBe(
      "Seen.",
    );
    // Said once: the form stays, and its alert is what a screen reader reads.
    expect(liveRegion().textContent).toBe("");
  });

  it("refuses a note with a line break before it asks anything, and keeps it", async () => {
    renderTable("owner");
    await type("one\ntwo");

    fireEvent.click(screen.getByRole("button", { name: /^acknowledge/i }));

    expect(actions.acknowledgeReview).not.toHaveBeenCalled();
    expect((await screen.findByRole("alert")).textContent).toMatch(/note/i);
    expect((screen.getByRole("textbox", { name: /note/i }) as HTMLTextAreaElement).value).toBe(
      "one\ntwo",
    );
  });

  // The answer can reach the page together with the refreshed tree, so that the form is gone before
  // its own code runs again: what it does afterwards must not need the form to be there.
  function formGoesBeforeTheAnswer(answer: object) {
    const view = render(
      <ReviewsStatus>
        <ReviewsTable reviews={[OPEN]} merchantId={MERCHANT} viewerRole="owner" />
      </ReviewsStatus>,
    );
    actions.acknowledgeReview.mockImplementation(async () => {
      view.rerender(
        <ReviewsStatus>
          <ReviewsTable
            reviews={[{ ...OPEN, acknowledged_at: "2026-12-09T12:00:00.000Z", note: "Seen." }]}
            merchantId={MERCHANT}
            viewerRole="owner"
          />
        </ReviewsStatus>,
      );
      return answer;
    });
  }

  it("says it was done and gives the focus to the table, even when the form is already gone", async () => {
    formGoesBeforeTheAnswer({ done: true });
    await type("Seen.");

    fireEvent.click(screen.getByRole("button", { name: /^acknowledge/i }));

    await waitFor(() => expect(liveRegion().textContent).toMatch(/acknowledged/i));
    expect(document.activeElement?.id).toBe(REVIEWS_TABLE_ID);
  });

  it("says a stale answer too, and gives the focus to the table, when the form is already gone", async () => {
    formGoesBeforeTheAnswer({ error: "Someone acknowledged this finding already.", stale: true });
    await type("Seen.");

    fireEvent.click(screen.getByRole("button", { name: /^acknowledge/i }));

    await waitFor(() => expect(liveRegion().textContent).toMatch(/already/i));
    expect(document.activeElement?.id).toBe(REVIEWS_TABLE_ID);
  });
});
