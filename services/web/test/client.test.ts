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

import { getMe, listPayments, postRefund, UnauthorizedError } from "../lib/api/client";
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

describe("postRefund", () => {
  const PAYMENT_ID = "11111111-1111-4111-8111-111111111111";
  const KEY = "22222222-2222-4222-8222-222222222222";

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch(response: Response | Error) {
    const fetchMock = vi.fn(async () => {
      if (response instanceof Error) {
        throw response;
      }
      return response;
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  function sentRequest(fetchMock: ReturnType<typeof stubFetch>) {
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    return { url, init, headers: init.headers as Record<string, string> };
  }

  it("sends the amount as whole minor units, with the key, the merchant and the token", async () => {
    const fetchMock = stubFetch(new Response("{}", { status: 201 }));

    const result = await postRefund(
      MERCHANT_ID,
      PAYMENT_ID,
      { amountMinor: 1050, reason: "duplicate" },
      KEY,
    );

    const { url, init, headers } = sentRequest(fetchMock);
    expect(result).toEqual({ ok: true });
    expect(url).toBe(`http://api.test/v1/payments/${PAYMENT_ID}/refunds`);
    expect(init.method).toBe("POST");
    expect(headers.authorization).toBe("Bearer test-token");
    expect(headers["x-merchant-id"]).toBe(MERCHANT_ID);
    expect(headers["idempotency-key"]).toBe(KEY);
    expect(JSON.parse(init.body as string)).toEqual({ amount_minor: 1050, reason: "duplicate" });
  });

  it("leaves the reason out when there is none", async () => {
    const fetchMock = stubFetch(new Response("{}", { status: 201 }));

    await postRefund(MERCHANT_ID, PAYMENT_ID, { amountMinor: 500, reason: undefined }, KEY);

    expect(JSON.parse(sentRequest(fetchMock).init.body as string)).toEqual({ amount_minor: 500 });
  });

  it("treats the answer to a repeated request as success too", async () => {
    stubFetch(new Response("{}", { status: 200 }));

    const result = await postRefund(
      MERCHANT_ID,
      PAYMENT_ID,
      { amountMinor: 1, reason: undefined },
      KEY,
    );

    expect(result).toEqual({ ok: true });
  });

  it("keeps only the status and the code of a refusal", async () => {
    stubFetch(
      new Response(
        JSON.stringify({
          error: { code: "step_up_required", message: "Recent two-factor needed" },
        }),
        { status: 403 },
      ),
    );

    const result = await postRefund(
      MERCHANT_ID,
      PAYMENT_ID,
      { amountMinor: 1, reason: undefined },
      KEY,
    );

    expect(result).toEqual({ ok: false, status: 403, code: "step_up_required" });
  });

  describe("the API answers 200 to a repeated key with the refund it already made", () => {
    const repeat = (status: string) =>
      stubFetch(new Response(JSON.stringify({ data: { status } }), { status: 200 }));
    const send = () =>
      postRefund(MERCHANT_ID, PAYMENT_ID, { amountMinor: 1, reason: undefined }, KEY);

    it.each(["pending", "succeeded"])("a %s refund is a success", async (status) => {
      repeat(status);

      expect(await send()).toEqual({ ok: true });
    });

    it("a refund the provider refused is shown as refused, never as done", async () => {
      repeat("failed");

      expect(await send()).toEqual({ ok: false, status: 422, code: "provider_rejected" });
    });

    it("a refund that never reached the provider is unconfirmed, not done", async () => {
      repeat("created");

      expect(await send()).toEqual({ ok: false, status: 0, code: "unconfirmed" });
    });
  });

  it.each([
    ["a literal null", "null"],
    ["a number", "42"],
    ["an array", "[]"],
    ["an error without a code", '{"error":{}}'],
  ])("reads a refusal whose body is %s without throwing", async (_name, text) => {
    stubFetch(new Response(text, { status: 500 }));

    const result = await postRefund(
      MERCHANT_ID,
      PAYMENT_ID,
      { amountMinor: 1, reason: undefined },
      KEY,
    );

    expect(result).toEqual({ ok: false, status: 500, code: "error" });
  });

  it("copes with an answer that is not JSON", async () => {
    stubFetch(new Response("<html>Bad gateway</html>", { status: 502 }));

    const result = await postRefund(
      MERCHANT_ID,
      PAYMENT_ID,
      { amountMinor: 1, reason: undefined },
      KEY,
    );

    expect(result).toEqual({ ok: false, status: 502, code: "error" });
  });

  it("reports an answer that never came as status 0, because the refund may have been made", async () => {
    stubFetch(new Error("socket hang up"));

    const result = await postRefund(
      MERCHANT_ID,
      PAYMENT_ID,
      { amountMinor: 1, reason: undefined },
      KEY,
    );

    expect(result).toEqual({ ok: false, status: 0, code: "network" });
  });

  it("raises an expired session instead of reporting it as a refusal", async () => {
    stubFetch(new Response("{}", { status: 401 }));

    await expect(
      postRefund(MERCHANT_ID, PAYMENT_ID, { amountMinor: 1, reason: undefined }, KEY),
    ).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("never puts the payment id in the address unescaped", async () => {
    const fetchMock = stubFetch(new Response("{}", { status: 201 }));

    await postRefund(MERCHANT_ID, "../x?y=1", { amountMinor: 1, reason: undefined }, KEY);

    expect(sentRequest(fetchMock).url).toBe("http://api.test/v1/payments/..%2Fx%3Fy%3D1/refunds");
  });
});
