import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const navigation = vi.hoisted(() => ({
  redirect: vi.fn((to: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  }),
}));
vi.mock("next/navigation", () => navigation);

const MERCHANT = "00000000-0000-4000-8000-000000000001";
const api = vi.hoisted(() => ({
  postSupportQuestion: vi.fn(),
  postReportQuestion: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => api);
vi.mock("../lib/api/session", () => ({
  requireActive: async () => ({ merchant: { merchant_id: MERCHANT, role: "support" } }),
}));

import { askReports, askSupport } from "../lib/ask-actions";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

const SUPPORT = { answer: "It was refunded.", handed_off: false, model: "m", prompt_version: "p" };
const REPORT = {
  model: "m",
  prompt_version: "p",
  sql: "SELECT 1",
  declined: false,
  columns: ["n"],
  rows: [[1]],
};

beforeEach(() => {
  vi.clearAllMocks();
  api.postSupportQuestion.mockResolvedValue({ ok: true, answer: SUPPORT });
  api.postReportQuestion.mockResolvedValue({ ok: true, answer: REPORT });
});

describe.each([
  ["the support assistant", askSupport, "postSupportQuestion", SUPPORT],
  ["the data", askReports, "postReportQuestion", REPORT],
] as const)("asking %s", (_label, ask, call, answer) => {
  it("asks for the merchant of the session, with the trimmed question, and hands the answer back", async () => {
    const state = await ask(MERCHANT, form({ question: "  Why did it fail?  " }));

    expect(state).toEqual({ answer });
    expect(api[call]).toHaveBeenCalledWith(MERCHANT, "Why did it fail?");
  });

  it("refuses a merchant the session has moved away from, before asking the model", async () => {
    const state = await ask("99999999-9999-4999-8999-999999999999", form({ question: "x" }));

    expect(state.error).toMatch(/different merchant/i);
    expect(api[call]).not.toHaveBeenCalled();
  });

  it.each<Record<string, string>>([
    {},
    { question: "" },
    { question: "   " },
    { question: "x".repeat(501) },
    { question: "a\nb" },
  ])("asks the model nothing for %j", async (fields) => {
    const state = await ask(MERCHANT, form(fields));

    expect(state.error).toMatch(/1 to 500 characters/);
    expect(api[call]).not.toHaveBeenCalled();
  });

  it("says what was refused in words written here, with no answer", async () => {
    api[call].mockResolvedValue({ ok: false, status: 503, code: "<b>support_unavailable</b>" });

    const state = await ask(MERCHANT, form({ question: "x" }));

    expect(state.error).toMatch(/not available in this environment/i);
    expect(state.error).not.toContain("<b>");
    expect(state.answer).toBeUndefined();
  });

  it("sends a refused session to sign in", async () => {
    api[call].mockRejectedValue(new api.UnauthorizedError());

    await expect(ask(MERCHANT, form({ question: "x" }))).rejects.toMatchObject({ to: "/login" });
  });
});
