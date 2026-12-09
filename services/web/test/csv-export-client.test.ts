import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The client is server-only and reads the Supabase session; both are stubbed so the test exercises
// only how it asks for a CSV file and what it makes of the answer.
vi.mock("server-only", () => ({}));
vi.mock("../lib/env", () => ({ apiUrl: "http://api.test", usePreviewFixtures: false }));
vi.mock("../lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: "test-token" } } }) },
  }),
}));

import { getCsvExport, UnauthorizedError } from "../lib/api/client";

const MERCHANT_ID = "00000000-0000-4000-8000-000000000001";
// Written as code points, never as characters: a byte order mark and a line end are invisible.
const BOM = String.fromCharCode(0xfeff);
const CRLF = String.fromCharCode(13, 10);

function csv(body: string, status = 200, type = "text/csv; charset=utf-8") {
  return vi.fn(async () => new Response(body, { status, headers: { "content-type": type } }));
}

function respondWithJson(body: unknown, status: number): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("reading a CSV export", () => {
  it("asks for the merchant, with the filters encoded, and gives the text back as it was written", async () => {
    const fetchMock = csv(`id${CRLF}1${CRLF}`);
    vi.stubGlobal("fetch", fetchMock);

    const result = await getCsvExport(MERCHANT_ID, "payments", { q: "a&b", status: "open,paid" });

    expect(result).toEqual({ ok: true, body: `id${CRLF}1${CRLF}` });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    expect(`${parsed.origin}${parsed.pathname}`).toBe("http://api.test/v1/exports/payments.csv");
    expect(Object.fromEntries(parsed.searchParams)).toEqual({ q: "a&b", status: "open,paid" });
    const headers = new Headers(init.headers);
    expect(headers.get("x-merchant-id")).toBe(MERCHANT_ID);
    expect(headers.get("authorization")).toBe("Bearer test-token");
    expect(init.cache).toBe("no-store");
  });

  it("keeps the byte order mark the file starts with, which a spreadsheet needs to read UTF-8", async () => {
    vi.stubGlobal("fetch", csv(`${BOM}id${CRLF}`));

    const result = await getCsvExport(MERCHANT_ID, "ledger", {});

    expect(result).toEqual({ ok: true, body: `${BOM}id${CRLF}` });
  });

  it("has no query string when there are no filters", async () => {
    const fetchMock = csv("id");
    vi.stubGlobal("fetch", fetchMock);

    await getCsvExport(MERCHANT_ID, "ledger", {});

    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(
      "http://api.test/v1/exports/ledger.csv",
    );
  });

  it("does not hand over a success that is not a CSV file (a proxy's page, say)", async () => {
    vi.stubGlobal("fetch", csv("<html>sorry</html>", 200, "text/html"));

    expect(await getCsvExport(MERCHANT_ID, "payments", {})).toEqual({
      ok: false,
      status: 502,
      code: "bad_response",
    });
  });

  it("keeps only the status and the code of a refusal", async () => {
    respondWithJson({ error: { code: "export_too_large", message: "words" } }, 422);

    expect(await getCsvExport(MERCHANT_ID, "payments", {})).toEqual({
      ok: false,
      status: 422,
      code: "export_too_large",
    });
  });

  it("treats a 401 as the sign-in's to handle", async () => {
    respondWithJson({ error: { code: "unauthenticated", message: "x" } }, 401);

    await expect(getCsvExport(MERCHANT_ID, "payments", {})).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });

  it("a connection that drops while the body is read is an answer that never came, not a crash", async () => {
    const broken = new ReadableStream({
      start(controller) {
        controller.error(new TypeError("terminated"));
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () => new Response(broken, { status: 200, headers: { "content-type": "text/csv" } }),
      ),
    );

    expect(await getCsvExport(MERCHANT_ID, "payments", {})).toEqual({
      ok: false,
      status: 0,
      code: "network",
    });
  });

  it("reports an answer that never came as status 0", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );

    expect(await getCsvExport(MERCHANT_ID, "payments", {})).toEqual({
      ok: false,
      status: 0,
      code: "network",
    });
  });
});
