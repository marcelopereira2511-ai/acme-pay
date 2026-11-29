import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The client is server-only and reads the Supabase session; both are stubbed so
// the test exercises only how it reads the API's response envelope.
vi.mock("server-only", () => ({}));
vi.mock("../lib/env", () => ({ apiUrl: "http://api.test", usePreviewFixtures: false }));
vi.mock("../lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: "test-token" } } }) },
  }),
}));

import { getMe, listPayments } from "../lib/api/client";
import { samplePayments } from "../lib/api/fixtures";

const MERCHANT_ID = "00000000-0000-4000-8000-000000000001";

function respondWith(body: unknown, status = 200): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

describe("API client response envelopes", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads a paginated list as { data: [...], next_cursor }", async () => {
    respondWith({ data: samplePayments, next_cursor: "cursor-2" });

    const page = await listPayments(MERCHANT_ID);

    expect(page.data).toHaveLength(samplePayments.length);
    expect(page.nextCursor).toBe("cursor-2");
  });

  it("reports no next page when next_cursor is null", async () => {
    respondWith({ data: [], next_cursor: null });

    const page = await listPayments(MERCHANT_ID);

    expect(page.data).toEqual([]);
    expect(page.nextCursor).toBeNull();
  });

  it("still reads a single resource as { data: {...} }", async () => {
    respondWith({
      data: {
        user_id: "u1",
        assurance_level: "aal1",
        terms: { current_version: "2026-11-15", accepted: true },
        memberships: [],
      },
    });

    const me = await getMe();

    expect(me.user_id).toBe("u1");
  });
});
