import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const exporter = vi.hoisted(() => ({ downloadMyData: vi.fn() }));
vi.mock("../lib/account-export", () => exporter);

import { GET } from "../app/(account)/account/export/route";

// The address the server was started on, which in a container is 0.0.0.0: a
// redirect built from it would send the person there.
const SERVER_ADDRESS = "http://0.0.0.0:3000/account/export";

function request(headers: Record<string, string> = {}): Request {
  return new Request(SERVER_ADDRESS, { headers });
}

beforeEach(() => {
  vi.clearAllMocks();
  exporter.downloadMyData.mockResolvedValue({
    kind: "file",
    filename: "acme-pay-my-data-2026-11-30.json",
    body: '{\n  "user_id": "u-1"\n}\n',
  });
});

describe("GET /account/export", () => {
  it("serves the file as an attachment that nothing keeps and nothing reinterprets", async () => {
    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="acme-pay-my-data-2026-11-30.json"',
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toBe('{\n  "user_id": "u-1"\n}\n');
  });

  it("sends a missing second factor to the code screen, with a relative address", async () => {
    exporter.downloadMyData.mockResolvedValue({ kind: "step_up" });

    const response = await GET(request());

    expect(response.status).toBe(307);
    // Relative: resolved by the browser against the address it used, never the
    // one the server was started on.
    expect(response.headers.get("location")).toBe("/step-up?next=%2Faccount");
    expect(response.headers.get("location")).not.toContain("0.0.0.0");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("sends an expired session to sign-in, also with a relative address", async () => {
    exporter.downloadMyData.mockResolvedValue({ kind: "login" });

    const response = await GET(request());

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("/login");
  });

  it("answers 502 in plain words when the export failed, and nothing from the API", async () => {
    exporter.downloadMyData.mockResolvedValue({
      kind: "error",
      message: "Your data could not be exported right now. Try again.",
    });

    const response = await GET(request());

    expect(response.status).toBe(502);
    expect(response.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toMatch(/could not be exported/);
  });

  it("refuses a request another site made, without asking the API for anything", async () => {
    const response = await GET(request({ "sec-fetch-site": "cross-site" }));

    expect(response.status).toBe(403);
    expect(exporter.downloadMyData).not.toHaveBeenCalled();
  });

  it.each(["same-origin", "same-site", "none"])(
    "serves a request that is %s, or that the person made by typing the address",
    async (site) => {
      const response = await GET(request({ "sec-fetch-site": site }));

      expect(response.status).toBe(200);
    },
  );

  it("serves a request from a client that sends no such header", async () => {
    const response = await GET(request());

    expect(response.status).toBe(200);
  });
});
