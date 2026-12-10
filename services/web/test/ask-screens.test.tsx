// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ askSupport: vi.fn(), askReports: vi.fn() }));
vi.mock("../lib/ask-actions", () => actions);

import { ReportAnswerView, SupportAnswerView } from "../components/ask/AnswerViews";
import { AskBox } from "../components/ask/AskBox";
import { Announcer } from "../components/ui/Announcer";
import type { ReportAnswer, SupportAnswer } from "../lib/api/types";

const MERCHANT = "00000000-0000-4000-8000-000000000001";
const SUPPORT: SupportAnswer = {
  answer: "The payment failed because the customer's bank declined it.\nNo refund is needed.",
  handed_off: false,
  model: "gemini-test",
  prompt_version: "support-1",
};
const REPORT: ReportAnswer = {
  model: "gemini-test",
  prompt_version: "text2sql-1",
  sql: "SELECT day, total FROM reports.merchant_daily",
  declined: false,
  columns: ["day", "total"],
  rows: [
    ["2026-12-08", 1200],
    ["2026-12-09", null],
  ],
  truncated: false,
};

function deferred<T>() {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

beforeEach(() => {
  actions.askSupport.mockReset().mockResolvedValue({ answer: SUPPORT });
  actions.askReports.mockReset().mockResolvedValue({ answer: REPORT });
});
afterEach(cleanup);

function renderBox(kind: "support" | "reports") {
  return render(
    <Announcer>
      <AskBox merchantId={MERCHANT} kind={kind} label="Your question" placeholder="Ask" />
    </Announcer>,
  );
}

function ask(text: string) {
  fireEvent.change(screen.getByLabelText("Your question"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
}

describe("asking the support assistant", () => {
  it("sends the question for the merchant, shows the answer as text with its source, and takes the focus", async () => {
    renderBox("support");

    ask("Why did it fail?");

    const answer = await screen.findByRole("region", { name: "Answer" });
    expect(answer.textContent).toContain("declined it");
    expect(answer.textContent).toMatch(/Written by an AI model \(gemini-test, prompt support-1\)/);
    expect(answer.textContent).toMatch(/can be wrong/i);
    await waitFor(() => expect(document.activeElement).toBe(answer));
    const data = actions.askSupport.mock.calls[0]?.[1] as FormData;
    expect(data.get("question")).toBe("Why did it fail?");
    expect(actions.askSupport.mock.calls[0]?.[0]).toBe(MERCHANT);
    expect(actions.askReports).not.toHaveBeenCalled();
  });

  it("says when the question was handed to a person", async () => {
    actions.askSupport.mockResolvedValue({ answer: { ...SUPPORT, handed_off: true } });
    renderBox("support");

    ask("Something odd");

    expect((await screen.findByRole("region", { name: "Answer" })).textContent).toMatch(
      /handed it to a person/i,
    );
  });

  it("shows an answer with markup as text, never as markup", async () => {
    actions.askSupport.mockResolvedValue({
      answer: { ...SUPPORT, answer: "<img src=x onerror=alert(1)> and <b>bold</b>" },
    });
    renderBox("support");

    ask("x");

    const answer = await screen.findByRole("region", { name: "Answer" });
    expect(answer.querySelector("img")).toBeNull();
    expect(answer.querySelector("b")).toBeNull();
    expect(answer.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("keeps the question and says why it was refused, with no answer", async () => {
    actions.askSupport.mockResolvedValue({
      error: "The assistant is not available in this environment.",
    });
    renderBox("support");

    ask("Why?");

    expect((await screen.findByRole("alert")).textContent).toMatch(/not available/i);
    expect((screen.getByLabelText("Your question") as HTMLTextAreaElement).value).toBe("Why?");
    expect(screen.queryByRole("region", { name: "Answer" })).toBeNull();
  });

  it("takes an old answer off the page when the next question is refused", async () => {
    renderBox("support");
    ask("First?");
    await screen.findByRole("region", { name: "Answer" });
    actions.askSupport.mockResolvedValue({
      error: "The assistant is not available in this environment.",
    });

    ask("Second?");

    await screen.findByRole("alert");
    expect(screen.queryByRole("region", { name: "Answer" })).toBeNull();
  });

  it.each(["", "   ", "a\nb"])("asks the model nothing for %j", (text) => {
    renderBox("support");

    ask(text);

    expect(screen.getByRole("alert").textContent).toMatch(/1 to 500 characters/);
    expect(actions.askSupport).not.toHaveBeenCalled();
  });

  it("asks once for a double click, with the button busy and not off, and keeps the old answer until the new one", async () => {
    const answer = deferred<{ answer: SupportAnswer }>();
    actions.askSupport.mockReturnValue(answer.promise);
    renderBox("support");
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "Why?" } });
    const button = screen.getByRole("button", { name: "Ask" });

    fireEvent.click(button);
    fireEvent.click(button);

    await waitFor(() => expect(screen.getByRole("button", { name: /asking/i })).toBeTruthy());
    expect(actions.askSupport).toHaveBeenCalledTimes(1);
    const busy = screen.getByRole("button", { name: /asking/i });
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect((busy as HTMLButtonElement).disabled).toBe(false);
    await act(async () => answer.settle({ answer: SUPPORT }));
    expect(await screen.findByRole("region", { name: "Answer" })).toBeTruthy();
  });
});

describe("asking the data", () => {
  it("shows the query that was run and its rows as text", async () => {
    renderBox("reports");

    ask("How much each day?");

    const answer = await screen.findByRole("region", { name: "Answer" });
    expect(answer.textContent).toContain("SELECT day, total FROM reports.merchant_daily");
    const table = screen.getByRole("table", { name: "Result of the query" });
    expect([...table.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual([
      "day",
      "total",
    ]);
    expect([...table.querySelectorAll("tbody td")].map((cell) => cell.textContent)).toEqual([
      "2026-12-08",
      "1200",
      "2026-12-09",
      "—",
    ]);
    expect(actions.askReports).toHaveBeenCalled();
    expect(actions.askSupport).not.toHaveBeenCalled();
  });
});

describe("the answers", () => {
  it("a declined question says why, as text, and shows no table", () => {
    render(
      <ReportAnswerView
        answer={{
          ...REPORT,
          sql: null,
          declined: true,
          reason: "<b>That needs another merchant's data.</b>",
          columns: [],
          rows: [],
        }}
      />,
    );

    expect(screen.getByText(/did not run a query/i).textContent).toContain(
      "another merchant's data",
    );
    expect(document.querySelector("b")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("a query with no rows says so", () => {
    render(<ReportAnswerView answer={{ ...REPORT, rows: [] }} />);

    expect(screen.getByText(/returned no rows/i)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("a cut result says so", () => {
    render(<ReportAnswerView answer={{ ...REPORT, truncated: true }} />);

    expect(screen.getByText(/only the first rows/i)).toBeTruthy();
  });

  it("a cell with markup is text, and a long one is cut", () => {
    render(
      <ReportAnswerView
        answer={{
          ...REPORT,
          columns: ["c"],
          rows: [["<img src=x onerror=alert(1)>"], ["y".repeat(500)]],
        }}
      />,
    );

    expect(document.querySelector("img")).toBeNull();
    const cells = [...document.querySelectorAll("tbody td")].map((cell) => cell.textContent ?? "");
    expect(cells[0]).toBe("<img src=x onerror=alert(1)>");
    expect(cells[1]?.length).toBeLessThan(250);
  });

  it("a support answer without a hand-off does not say one", () => {
    render(<SupportAnswerView answer={SUPPORT} />);

    expect(screen.queryByText(/handed it to a person/i)).toBeNull();
  });
});
