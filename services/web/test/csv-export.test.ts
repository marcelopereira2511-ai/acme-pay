import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const MERCHANT = "00000000-0000-4000-8000-000000000001";

const api = vi.hoisted(() => ({
  getCsvExport: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => api);

const session = vi.hoisted(() => ({
  role: "analyst" as string,
}));
vi.mock("../lib/api/session", () => ({
  requireActive: async () => ({ merchant: { merchant_id: MERCHANT, role: session.role } }),
}));

import { downloadCsv } from "../lib/csv-export";

const NOW = new Date("2026-12-09T10:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  session.role = "analyst";
  api.getCsvExport.mockResolvedValue({ ok: true, body: "\uFEFFid\r\n" });
});

describe("downloadCsv", () => {
  it("asks for the merchant of the session and gives the file a name of its own", async () => {
    const outcome = await downloadCsv("payments", {}, NOW);

    expect(outcome).toEqual({
      kind: "file",
      filename: "acme-pay-payments-2026-12-09.csv",
      body: "\uFEFFid\r\n",
    });
    expect(api.getCsvExport).toHaveBeenCalledWith(MERCHANT, "payments", {});
  });

  it("turns the list's filters, read from the address, into the API's", async () => {
    await downloadCsv(
      "reconciliation",
      { q: "coffee", status: ["open", "paid"], from: "2026-11-02", to: "2026-11-03" },
      NOW,
    );

    expect(api.getCsvExport).toHaveBeenCalledWith(MERCHANT, "reconciliation", {
      q: "coffee",
      status: "open,paid",
      created_from: "2026-11-02T00:00:00.000Z",
      created_before: "2026-11-04T00:00:00.000Z",
    });
  });

  it("sends the ledger only the dates", async () => {
    await downloadCsv("ledger", { q: "coffee", status: "paid", from: "2026-11-02" }, NOW);

    expect(api.getCsvExport).toHaveBeenCalledWith(MERCHANT, "ledger", {
      created_from: "2026-11-02T00:00:00.000Z",
    });
  });

  it("drops a filter that is not valid instead of passing it on", async () => {
    await downloadCsv("payments", { from: "yesterday", status: "nope", q: "a\nb" }, NOW);

    expect(api.getCsvExport).toHaveBeenCalledWith(MERCHANT, "payments", {});
  });

  it.each(["developer", "support"])(
    "does not ask the API for a %s, whose role cannot",
    async (role) => {
      session.role = role;

      const outcome = await downloadCsv("payments", {}, NOW);

      expect(outcome).toEqual({ kind: "forbidden" });
      expect(api.getCsvExport).not.toHaveBeenCalled();
    },
  );

  it("says when the file is too large, which the person can fix by narrowing", async () => {
    api.getCsvExport.mockResolvedValue({ ok: false, status: 422, code: "export_too_large" });

    expect(await downloadCsv("payments", {}, NOW)).toEqual({ kind: "too_large" });
  });

  it("reports the API's own refusal of the role as forbidden", async () => {
    api.getCsvExport.mockResolvedValue({ ok: false, status: 403, code: "forbidden" });

    expect(await downloadCsv("payments", {}, NOW)).toEqual({ kind: "forbidden" });
  });

  it.each([
    [0, "network"],
    [400, "validation_error"],
    [500, "error"],
    [502, "bad_response"],
  ])("is a failure, with nothing from the API, for %s %s", async (status, code) => {
    api.getCsvExport.mockResolvedValue({ ok: false, status, code });

    expect(await downloadCsv("payments", {}, NOW)).toEqual({ kind: "failed" });
  });

  it("sends an expired session to sign-in", async () => {
    api.getCsvExport.mockRejectedValue(new api.UnauthorizedError("no"));

    expect(await downloadCsv("payments", {}, NOW)).toEqual({ kind: "login" });
  });
});
