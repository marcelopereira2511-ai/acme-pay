import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const api = vi.hoisted(() => ({
  getExport: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => api);

import { downloadMyData } from "../lib/account-export";

const NOW = new Date("2026-11-30T12:00:00Z");
const DATA = { user_id: "u-1", exported_at: "2026-11-30T12:00:00.000Z", memberships: [] };

beforeEach(() => {
  vi.clearAllMocks();
  api.getExport.mockResolvedValue({ ok: true, data: DATA });
});

describe("downloadMyData", () => {
  it("makes a JSON file named for the day, holding what the API sent and nothing around it", async () => {
    const outcome = await downloadMyData(NOW);

    expect(outcome.kind).toBe("file");
    if (outcome.kind !== "file") {
      return;
    }
    expect(outcome.filename).toBe("acme-pay-my-data-2026-11-30.json");
    expect(JSON.parse(outcome.body)).toEqual(DATA);
    // Readable when opened in an editor.
    expect(outcome.body).toContain("\n");
  });

  it("sends the person to enter a code when the second factor is missing", async () => {
    api.getExport.mockResolvedValue({ ok: false, status: 403, code: "step_up_required" });

    expect(await downloadMyData(NOW)).toEqual({ kind: "step_up" });
  });

  it("sends the person to sign in when the API no longer accepts the session", async () => {
    api.getExport.mockRejectedValue(new api.UnauthorizedError("rejected"));

    expect(await downloadMyData(NOW)).toEqual({ kind: "login" });
  });

  it("says it failed, in fixed words, for any other failure", async () => {
    api.getExport.mockResolvedValue({ ok: false, status: 500, code: "internal_error" });

    const outcome = await downloadMyData(NOW);

    expect(outcome.kind).toBe("error");
    if (outcome.kind === "error") {
      expect(outcome.message).not.toContain("internal_error");
    }
  });

  it("does not hide an unexpected failure", async () => {
    api.getExport.mockRejectedValue(new Error("boom"));

    await expect(downloadMyData(NOW)).rejects.toThrow("boom");
  });
});
