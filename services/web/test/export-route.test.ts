import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const exporter = vi.hoisted(() => ({ downloadCsv: vi.fn() }));
vi.mock("../lib/csv-export", () => exporter);

import { GET } from "../app/(app)/exports/[kind]/route";

// The address the server was started on, which in a container is 0.0.0.0: a redirect built from it
// would send the person there.
const SERVER_ADDRESS = "http://0.0.0.0:3000/exports/payments";

const request = (query = "", headers: Record<string, string> = {}) =>
  new Request(`${SERVER_ADDRESS}${query}`, { headers });
const params = (kind: string) => ({ params: Promise.resolve({ kind }) });

beforeEach(() => {
  vi.clearAllMocks();
  exporter.downloadCsv.mockResolvedValue({
    kind: "file",
    filename: "acme-pay-payments-2026-12-09.csv",
    body: "﻿id\r\n",
  });
});

describe("GET /exports/:kind", () => {
  it("serves the file as an attachment that nothing keeps and nothing reinterprets", async () => {
    const response = await GET(request(), params("payments"));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="acme-pay-payments-2026-12-09.csv"',
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    // The bytes, not response.text(), which would drop the byte order mark the file starts with.
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes.slice(3))).toBe(`id${String.fromCharCode(13, 10)}`);
  });

  it("passes the kind and the address's own filters on, and nothing else", async () => {
    await GET(request("?q=coffee&status=paid&status=open&from=2026-11-02"), params("ledger"));

    expect(exporter.downloadCsv).toHaveBeenCalledWith("ledger", {
      q: "coffee",
      status: ["paid", "open"],
      from: "2026-11-02",
    });
  });

  it.each(["payments", "ledger", "reconciliation"])("knows %s", async (kind) => {
    expect((await GET(request(), params(kind))).status).toBe(200);
  });

  it.each(["", "constructor", "payments.csv", "../account", "PAYMENTS"])(
    "does not know %j, and asks nobody",
    async (kind) => {
      const response = await GET(request(), params(kind));

      expect(response.status).toBe(404);
      expect(exporter.downloadCsv).not.toHaveBeenCalled();
    },
  );

  it("refuses a request that another site made", async () => {
    const response = await GET(request("", { "sec-fetch-site": "cross-site" }), params("payments"));

    expect(response.status).toBe(403);
    expect(exporter.downloadCsv).not.toHaveBeenCalled();
  });

  it.each([
    ["too_large", "export=too_large"],
    ["failed", "export=failed"],
    ["forbidden", "export=forbidden"],
  ])(
    "sends %s back to the payments page with a notice, by a relative address",
    async (kind, query) => {
      exporter.downloadCsv.mockResolvedValue({ kind });

      const response = await GET(request(), params("payments"));

      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe(`/payments?${query}`);
      expect(response.headers.get("location")).not.toContain("0.0.0.0");
      expect(response.headers.get("cache-control")).toBe("no-store");
    },
  );

  it("sends an expired session to sign-in", async () => {
    exporter.downloadCsv.mockResolvedValue({ kind: "login" });

    const response = await GET(request(), params("payments"));

    expect(response.headers.get("location")).toBe("/login");
  });
});
