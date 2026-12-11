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

import {
  AccountErasedError,
  answerInvitation,
  deleteInvitation,
  deleteTeamMember,
  deleteWebhookEndpoint,
  getBalance,
  getExport,
  getMe,
  getRecoveryCodeStatus,
  getUnreadCount,
  listDisputes,
  listEndpointDeliveries,
  listNotifications,
  listPayments,
  listPayouts,
  listWebhookEndpoints,
  patchTeamRole,
  patchWebhookEndpoint,
  postAuthenticatorRecovery,
  postDeliveryResend,
  postEndpointRotation,
  postEndpointTest,
  postErasure,
  postInvitation,
  postMerchant,
  postNotificationRead,
  postNotificationsReadAll,
  postPayment,
  postPayout,
  postRecoveryCodes,
  postRefund,
  postReportQuestion,
  postReviewAcknowledge,
  postSupportQuestion,
  postWebhookEndpoint,
  postWebhookRetry,
  SessionExpiredError,
  UnauthorizedError,
} from "../lib/api/client";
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

  it("sends the filters and the cursor to the API, encoded, and nothing that was not asked for", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ data: [], next_cursor: null })),
    );
    vi.stubGlobal("fetch", fetchMock);

    await listPayments(MERCHANT_ID, {
      cursor: "abc",
      filters: { q: "a&b", statuses: ["open", "paid"], from: "2026-11-02", to: "2026-11-03" },
    });

    const url = new URL(String((fetchMock.mock.calls[0] as unknown as [string])[0]));
    expect(url.pathname).toBe("/v1/payments");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      limit: "25",
      cursor: "abc",
      q: "a&b",
      status: "open,paid",
      created_from: "2026-11-02T00:00:00.000Z",
      created_before: "2026-11-04T00:00:00.000Z",
    });
  });

  it("sends no filter when there is none", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ data: [], next_cursor: null })),
    );
    vi.stubGlobal("fetch", fetchMock);

    await listPayments(MERCHANT_ID);

    const url = new URL(String((fetchMock.mock.calls[0] as unknown as [string])[0]));
    expect(Object.fromEntries(url.searchParams)).toEqual({ limit: "25" });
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
        invitations_enabled: true,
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

describe("a 401 that says the account was erased", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function answer(status: number, body: unknown): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(body), { status })),
    );
  }

  const erased = { error: { code: "account_erased", message: "Authentication required" } };

  it("is told apart from any other 401, and is still an unauthorized error", async () => {
    answer(401, erased);

    const error = await getMe().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AccountErasedError);
    expect(error).toBeInstanceOf(UnauthorizedError);
  });

  it.each([
    ["a bad token", { error: { code: "unauthenticated", message: "Authentication required" } }],
    ["no code at all", {}],
    ["a body that is not an object", "null"],
  ])("a 401 for %s is an unauthorized error and not an erased account", async (_what, body) => {
    answer(401, body);

    const error = await getMe().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnauthorizedError);
    expect(error).not.toBeInstanceOf(AccountErasedError);
  });

  it("a session that ran out is told apart, and is still an unauthorized error", async () => {
    answer(401, { error: { code: "session_expired", message: "The session has ended" } });

    const error = await getMe().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SessionExpiredError);
    expect(error).toBeInstanceOf(UnauthorizedError);
    expect(error).not.toBeInstanceOf(AccountErasedError);
  });

  it("a session that ran out is told apart on the calls that do not read a page, too", async () => {
    answer(401, { error: { code: "session_expired", message: "The session has ended" } });

    await expect(getExport()).rejects.toBeInstanceOf(SessionExpiredError);
  });

  it("is told apart on the calls that do not read a page, too", async () => {
    answer(401, erased);

    await expect(getExport()).rejects.toBeInstanceOf(AccountErasedError);
    await expect(
      postRefund(
        MERCHANT_ID,
        "11111111-1111-4111-8111-111111111111",
        { amountMinor: 1, reason: undefined },
        "k",
      ),
    ).rejects.toBeInstanceOf(AccountErasedError);
  });
});

describe("the calls about the person's own account", () => {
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

  describe("postErasure", () => {
    it("asks the API to erase the token's own account, naming no one and no merchant", async () => {
      const fetchMock = stubFetch(new Response(null, { status: 204 }));

      const result = await postErasure();

      const { url, init, headers } = sentRequest(fetchMock);
      expect(result).toEqual({ ok: true });
      expect(url).toBe("http://api.test/v1/me/erasure");
      expect(init.method).toBe("POST");
      expect(headers.authorization).toBe("Bearer test-token");
      expect(headers["x-merchant-id"]).toBeUndefined();
      expect(init.body).toBeUndefined();
    });

    it("keeps only the status and the code of a refusal", async () => {
      stubFetch(
        new Response(JSON.stringify({ error: { code: "last_owner", message: "Shop A, Shop B" } }), {
          status: 409,
        }),
      );

      expect(await postErasure()).toEqual({ ok: false, status: 409, code: "last_owner" });
    });

    it("reads a refusal whose body is not JSON without throwing", async () => {
      stubFetch(new Response("<html>Bad gateway</html>", { status: 502 }));

      expect(await postErasure()).toEqual({ ok: false, status: 502, code: "error" });
    });

    it("reports an answer that never came as status 0, which is safe to try again", async () => {
      stubFetch(new Error("socket hang up"));

      expect(await postErasure()).toEqual({ ok: false, status: 0, code: "network" });
    });

    it("raises an expired session instead of reporting it as a refusal", async () => {
      stubFetch(new Response("{}", { status: 401 }));

      await expect(postErasure()).rejects.toBeInstanceOf(UnauthorizedError);
    });
  });

  describe("patchTeamRole and deleteTeamMember", () => {
    const MEMBER_ID = "11111111-1111-4111-8111-111111111111";

    it("changes a role with the token, the merchant and the new role, and nothing else", async () => {
      const fetchMock = stubFetch(new Response("{}", { status: 200 }));

      const result = await patchTeamRole(MERCHANT_ID, MEMBER_ID, "support");

      const { url, init, headers } = sentRequest(fetchMock);
      expect(result).toEqual({ ok: true });
      expect(url).toBe(`http://api.test/v1/team/${MEMBER_ID}`);
      expect(init.method).toBe("PATCH");
      expect(headers.authorization).toBe("Bearer test-token");
      expect(headers["x-merchant-id"]).toBe(MERCHANT_ID);
      expect(JSON.parse(init.body as string)).toEqual({ role: "support" });
      expect(headers["content-type"]).toBe("application/json");
      expect(init.cache).toBe("no-store");
      // An answer that never comes must not hang the page for ever.
      expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    it("removes a member with the token and the merchant, and no body", async () => {
      const fetchMock = stubFetch(new Response(null, { status: 204 }));

      const result = await deleteTeamMember(MERCHANT_ID, MEMBER_ID);

      const { url, init, headers } = sentRequest(fetchMock);
      expect(result).toEqual({ ok: true });
      expect(url).toBe(`http://api.test/v1/team/${MEMBER_ID}`);
      expect(init.method).toBe("DELETE");
      expect(headers.authorization).toBe("Bearer test-token");
      expect(headers["x-merchant-id"]).toBe(MERCHANT_ID);
      expect(init.body).toBeUndefined();
      // A DELETE that says it carries JSON and carries none is refused by the API.
      expect(headers["content-type"]).toBeUndefined();
      expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    it("encodes an id that is not one, so it cannot change the address", async () => {
      const fetchMock = stubFetch(new Response(null, { status: 204 }));

      await deleteTeamMember(MERCHANT_ID, "../payments?x=1");

      expect(sentRequest(fetchMock).url).toBe(
        `http://api.test/v1/team/${encodeURIComponent("../payments?x=1")}`,
      );
    });

    it("keeps only the status and the code of a refusal", async () => {
      stubFetch(
        new Response(
          JSON.stringify({ error: { code: "step_up_required", message: "Confirm with a code" } }),
          { status: 403 },
        ),
      );

      expect(await deleteTeamMember(MERCHANT_ID, MEMBER_ID)).toEqual({
        ok: false,
        status: 403,
        code: "step_up_required",
      });
    });

    it("reports an answer that never came as status 0", async () => {
      stubFetch(new Error("socket hang up"));

      expect(await patchTeamRole(MERCHANT_ID, MEMBER_ID, "analyst")).toEqual({
        ok: false,
        status: 0,
        code: "network",
      });
    });

    it("raises an expired session instead of reporting it as a refusal", async () => {
      stubFetch(new Response("{}", { status: 401 }));

      await expect(deleteTeamMember(MERCHANT_ID, MEMBER_ID)).rejects.toBeInstanceOf(
        UnauthorizedError,
      );
    });
  });

  describe("getExport", () => {
    const data = { user_id: "u-1", memberships: [] };

    it("reads the person's own data, with the token and without any cache", async () => {
      const fetchMock = stubFetch(new Response(JSON.stringify({ data }), { status: 200 }));

      const result = await getExport();

      const { url, init, headers } = sentRequest(fetchMock);
      expect(result).toEqual({ ok: true, data });
      expect(url).toBe("http://api.test/v1/me/export");
      expect(init.method ?? "GET").toBe("GET");
      expect(init.cache).toBe("no-store");
      expect(headers.authorization).toBe("Bearer test-token");
    });

    it("keeps only the status and the code of a refusal", async () => {
      stubFetch(
        new Response(JSON.stringify({ error: { code: "step_up_required", message: "no" } }), {
          status: 403,
        }),
      );

      expect(await getExport()).toEqual({ ok: false, status: 403, code: "step_up_required" });
    });

    it.each([
      ["a page of HTML", "<html>Welcome</html>"],
      ["JSON without data", "{}"],
      ["data that is not an object", '{"data": 3}'],
    ])("does not hand a file made of %s to the person", async (_name, text) => {
      stubFetch(new Response(text, { status: 200 }));

      expect(await getExport()).toEqual({ ok: false, status: 502, code: "bad_response" });
    });

    it("raises an expired session", async () => {
      stubFetch(new Response("{}", { status: 401 }));

      await expect(getExport()).rejects.toBeInstanceOf(UnauthorizedError);
    });
  });
});

describe("changes made through the API", () => {
  const INVITATION = "22222222-2222-4222-8222-222222222222";

  function capture(status = 204) {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(status === 204 ? null : "{}", { status });
      }),
    );
    return calls;
  }

  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("a change about the person alone names no merchant, and one with no body sends no content type", async () => {
    const calls = capture();

    await answerInvitation(INVITATION, "accept");

    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(calls[0]?.url).toBe(`http://api.test/v1/me/invitations/${INVITATION}/accept`);
    expect(headers).toEqual({ authorization: "Bearer test-token" });
  });

  it("making a merchant sends its body and no merchant header", async () => {
    const calls = capture(201);

    await postMerchant("Acme");

    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["x-merchant-id"]).toBeUndefined();
    expect(calls[0]?.init.body).toBe(JSON.stringify({ name: "Acme" }));
  });

  it("a change for a merchant names it", async () => {
    const calls = capture(201);

    await postInvitation(MERCHANT_ID, "p@example.com", "analyst");
    await deleteInvitation(MERCHANT_ID, INVITATION);

    for (const call of calls) {
      expect((call.init.headers as Record<string, string>)["x-merchant-id"]).toBe(MERCHANT_ID);
    }
    expect(calls[0]?.init.body).toBe(JSON.stringify({ email: "p@example.com", role: "analyst" }));
    expect(calls[1]?.url).toBe(`http://api.test/v1/invitations/${INVITATION}`);
    expect(calls[1]?.init.method).toBe("DELETE");
  });

  it("sending a failed webhook back posts to its own path, for the merchant, without a body", async () => {
    const calls = capture(200);

    const result = await postWebhookRetry(MERCHANT_ID, "42");

    expect(result).toEqual({ ok: true });
    expect(calls[0]?.url).toBe("http://api.test/v1/webhooks/inbox/42/retry");
    expect(calls[0]?.init.method).toBe("POST");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["x-merchant-id"]).toBe(MERCHANT_ID);
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it("acknowledging a finding posts the note to the payment's own path, for the merchant", async () => {
    const calls = capture(200);

    const result = await postReviewAcknowledge(MERCHANT_ID, "pay-1", "Refunded by hand.");

    expect(result).toEqual({ ok: true });
    expect(calls[0]?.url).toBe("http://api.test/v1/reviews/pay-1/acknowledge");
    expect(calls[0]?.init.method).toBe("POST");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["x-merchant-id"]).toBe(MERCHANT_ID);
    expect(calls[0]?.init.body).toBe(JSON.stringify({ note: "Refunded by hand." }));
  });

  it("encodes the payment id of a finding too", async () => {
    const calls = capture(200);

    await postReviewAcknowledge(MERCHANT_ID, "../../team?x=1", "x");

    expect(calls[0]?.url).toBe("http://api.test/v1/reviews/..%2F..%2Fteam%3Fx%3D1/acknowledge");
  });

  it("encodes the webhook id too", async () => {
    const calls = capture(200);

    await postWebhookRetry(MERCHANT_ID, "../../team?x=1");

    expect(calls[0]?.url).toBe("http://api.test/v1/webhooks/inbox/..%2F..%2Fteam%3Fx%3D1/retry");
  });

  it("encodes what it puts in a path, so an id cannot change the path", async () => {
    const calls = capture();

    await deleteInvitation(MERCHANT_ID, "../../team/x?y=z");

    expect(calls[0]?.url).toBe("http://api.test/v1/invitations/..%2F..%2Fteam%2Fx%3Fy%3Dz");
  });

  it("keeps only the status and the code of a refusal, never what the API wrote", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: { code: "already_invited", message: "private text" } }),
            {
              status: 409,
            },
          ),
      ),
    );

    expect(await postInvitation(MERCHANT_ID, "p@example.com", "analyst")).toEqual({
      ok: false,
      status: 409,
      code: "already_invited",
    });
  });

  it("a signed-out person is the sign-in's to handle", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 401 })),
    );

    await expect(answerInvitation(INVITATION, "decline")).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("an unreachable API is a network failure, not a throw", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );

    expect(await answerInvitation(INVITATION, "accept")).toEqual({
      ok: false,
      status: 0,
      code: "network",
    });
  });
});

describe("the recovery codes calls", () => {
  const CODES = Array.from({ length: 10 }, (_, index) => `ABCD-EFGH-JKLM-NP${index}Q`);

  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks for a new set as the person, naming nobody and no merchant, and gives the codes back", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ data: { codes: CODES } }), { status: 201 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await postRecoveryCodes();

    expect(result).toEqual({ ok: true, codes: CODES });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://api.test/v1/me/recovery-codes");
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
    expect(new Headers(init.headers).get("x-merchant-id")).toBeNull();
    expect(init.cache).toBe("no-store");
  });

  it("keeps only the status and the code of a refusal", async () => {
    respondWith({ error: { code: "step_up_required", message: "words" } }, 403);

    expect(await postRecoveryCodes()).toEqual({
      ok: false,
      status: 403,
      code: "step_up_required",
    });
  });

  it.each([
    ["no codes", { data: {} }],
    ["codes that are not text", { data: { codes: [1, 2] } }],
    ["text that is not a code", { data: { codes: ["<script>"] } }],
    ["an empty list", { data: { codes: [] } }],
    ["not an envelope", null],
  ])("does not hand out %s as a success", async (_label, body) => {
    respondWith(body, 201);

    const result = await postRecoveryCodes();

    expect(result).toEqual({ ok: false, status: 0, code: "unreadable" });
  });

  it("treats a 401 as the sign-in's to handle", async () => {
    respondWith({ error: { code: "unauthenticated", message: "x" } }, 401);

    await expect(postRecoveryCodes()).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("reports a network failure as status 0", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );

    expect(await postRecoveryCodes()).toEqual({ ok: false, status: 0, code: "network" });
  });

  it("spends a code by sending it, and only it", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await postAuthenticatorRecovery("ABCD-EFGH-JKLM-NPQR", "fresh-token");

    expect(result).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    // The token it was given, not the one in the session's cookies.
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer fresh-token");
    expect(url).toBe("http://api.test/v1/me/authenticator-recovery");
    expect(JSON.parse(String(init.body))).toEqual({ code: "ABCD-EFGH-JKLM-NPQR" });
  });

  it("reads how many codes are left, and when they were made", async () => {
    respondWith({ data: { remaining: 7, created_at: "2026-12-09T10:00:00.000Z" } });

    expect(await getRecoveryCodeStatus()).toEqual({
      remaining: 7,
      created_at: "2026-12-09T10:00:00.000Z",
    });
  });

  it("refuses a date that is not a date, which would break the page that shows it", async () => {
    respondWith({ data: { remaining: 7, created_at: "yesterday" } });

    await expect(getRecoveryCodeStatus()).rejects.toThrow();
  });

  it("reads no codes as none", async () => {
    respondWith({ data: { remaining: 0, created_at: null } });

    expect(await getRecoveryCodeStatus()).toEqual({ remaining: 0, created_at: null });
  });
});

describe("creating a payment", () => {
  const PAYMENT = "44444444-4444-4444-8444-444444444444";
  const KEY = "11111111-1111-4111-8111-111111111111";
  const input = { amountMinor: 1050, currency: "EUR", description: "Order 42" };

  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks the API for the merchant, with the key, and gives back the payment's id", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ data: { id: PAYMENT } }), { status: 201 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await postPayment(MERCHANT_ID, input, KEY);

    expect(result).toEqual({ ok: true, paymentId: PAYMENT });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://api.test/v1/payments");
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    expect(headers.get("x-merchant-id")).toBe(MERCHANT_ID);
    expect(headers.get("idempotency-key")).toBe(KEY);
    expect(headers.get("authorization")).toBe("Bearer test-token");
    expect(init.cache).toBe("no-store");
    // It gives up after a while, instead of waiting for ever for a provider that does not answer.
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({
      amount_minor: 1050,
      currency: "EUR",
      description: "Order 42",
    });
  });

  it("keeps only the status and the code of a refusal", async () => {
    respondWith({ error: { code: "provider_rejected", message: "words" } }, 422);

    expect(await postPayment(MERCHANT_ID, input, KEY)).toEqual({
      ok: false,
      status: 422,
      code: "provider_rejected",
    });
  });

  it.each([
    ["no id", { data: {} }],
    ["an id that is not one", { data: { id: "../../x" } }],
    ["no envelope", null],
  ])("a success with %s is not taken for one: the payment may exist", async (_l, body) => {
    respondWith(body, 201);

    expect(await postPayment(MERCHANT_ID, input, KEY)).toEqual({
      ok: false,
      status: 0,
      code: "unreadable",
    });
  });

  it("treats a 401 as the sign-in's to handle", async () => {
    respondWith({ error: { code: "unauthenticated", message: "x" } }, 401);

    await expect(postPayment(MERCHANT_ID, input, KEY)).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("reports an answer that never came as status 0", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );

    expect(await postPayment(MERCHANT_ID, input, KEY)).toEqual({
      ok: false,
      status: 0,
      code: "network",
    });
  });
});

describe("the webhook endpoint calls", () => {
  const ENDPOINT = "c0a80001-1111-4111-8111-aaaaaaaaaa01";
  const SECRET = `whsec_${"B".repeat(43)}=`;
  const MADE = {
    data: { id: ENDPOINT, url: "https://h.example.com/x", secret: SECRET, secret_version: 1 },
  };

  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function capture(body: unknown, status = 200) {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(status === 204 ? null : JSON.stringify(body), { status });
      }),
    );
    return calls;
  }

  it("registers an address for the merchant and gives the secret back, kept nowhere", async () => {
    const calls = capture(MADE, 201);

    const result = await postWebhookEndpoint(MERCHANT_ID, "https://h.example.com/x");

    expect(result).toEqual({ ok: true, endpointId: ENDPOINT, secret: SECRET, secretVersion: 1 });
    expect(calls[0]?.url).toBe("http://api.test/v1/webhook-endpoints");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.body).toBe(JSON.stringify({ url: "https://h.example.com/x" }));
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["x-merchant-id"]).toBe(MERCHANT_ID);
    expect(calls[0]?.init.cache).toBe("no-store");
  });

  it("rotates a secret at the endpoint's own path", async () => {
    const calls = capture({ data: { ...MADE.data, secret_version: 2 } });

    const result = await postEndpointRotation(MERCHANT_ID, ENDPOINT);

    expect(result).toMatchObject({ ok: true, secretVersion: 2 });
    expect(calls[0]?.url).toBe(`http://api.test/v1/webhook-endpoints/${ENDPOINT}/rotate-secret`);
  });

  it.each([
    ["no secret", { data: { id: ENDPOINT, secret_version: 1 } }],
    ["a secret that is not one", { data: { ...MADE.data, secret: "<script>" } }],
    ["an id that is not an id", { data: { ...MADE.data, id: "x" } }],
    ["a version of zero", { data: { ...MADE.data, secret_version: 0 } }],
    ["not an envelope", null],
  ])("does not hand out %s as a secret", async (_label, body) => {
    capture(body, 201);

    expect(await postWebhookEndpoint(MERCHANT_ID, "https://h.example.com/x")).toEqual({
      ok: false,
      status: 0,
      code: "unreadable",
    });
  });

  it("keeps only the status and the code of a refusal, never a secret", async () => {
    capture({ error: { code: "invalid_endpoint_url", message: "words" } }, 422);

    expect(await postWebhookEndpoint(MERCHANT_ID, "https://h.example.com/x")).toEqual({
      ok: false,
      status: 422,
      code: "invalid_endpoint_url",
    });
  });

  it("changes, removes, tests and resends at the right paths, for the merchant", async () => {
    const calls = capture({ data: {} });

    await patchWebhookEndpoint(MERCHANT_ID, ENDPOINT, { enabled: false });
    await deleteWebhookEndpoint(MERCHANT_ID, ENDPOINT);
    await postEndpointTest(MERCHANT_ID, ENDPOINT);
    await postDeliveryResend(MERCHANT_ID, "d-1");

    expect(
      calls.map((call) => `${call.init.method} ${call.url.replace("http://api.test/v1", "")}`),
    ).toEqual([
      `PATCH /webhook-endpoints/${ENDPOINT}`,
      `DELETE /webhook-endpoints/${ENDPOINT}`,
      `POST /webhook-endpoints/${ENDPOINT}/test`,
      "POST /webhook-deliveries/d-1/resend",
    ]);
    expect(calls[0]?.init.body).toBe(JSON.stringify({ enabled: false }));
    for (const call of calls) {
      expect((call.init.headers as Record<string, string>)["x-merchant-id"]).toBe(MERCHANT_ID);
    }
  });

  it("answers a deletion with no content as done", async () => {
    capture(null, 204);

    expect(await deleteWebhookEndpoint(MERCHANT_ID, ENDPOINT)).toEqual({ ok: true });
  });

  it("encodes what it puts in a path", async () => {
    const calls = capture({ data: {} });

    await postEndpointTest(MERCHANT_ID, "../../team?x=1");

    expect(calls[0]?.url).toBe("http://api.test/v1/webhook-endpoints/..%2F..%2Fteam%3Fx%3D1/test");
  });

  it("treats a 401 as the sign-in's to handle", async () => {
    capture({ error: { code: "unauthenticated", message: "x" } }, 401);

    await expect(
      postWebhookEndpoint(MERCHANT_ID, "https://h.example.com/x"),
    ).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("reads the endpoints and a page of an endpoint's deliveries", async () => {
    capture({
      data: [
        {
          id: ENDPOINT,
          url: "https://h.example.com/x",
          enabled: true,
          secret_version: 1,
          created_at: "2026-12-09T10:00:00.000Z",
        },
      ],
    });
    const endpoints = await listWebhookEndpoints(MERCHANT_ID);
    const calls = capture({
      data: [
        {
          id: "d-1",
          event_type: "payment.paid",
          status: "failed",
          attempts: 3,
          last_status: null,
          last_failure: "timeout",
          next_attempt_at: "2026-12-09T10:00:00.000Z",
          created_at: "2026-12-09T09:00:00.000Z",
          delivered_at: null,
          resent_from: null,
        },
      ],
      next_cursor: "abc",
    });

    const page = await listEndpointDeliveries(MERCHANT_ID, ENDPOINT, "cur");

    expect(endpoints.map((endpoint) => endpoint.id)).toEqual([ENDPOINT]);
    expect(page.nextCursor).toBe("abc");
    expect(page.data[0]?.last_failure).toBe("timeout");
    expect(calls[0]?.url).toContain(`/webhook-endpoints/${ENDPOINT}/deliveries?`);
    expect(calls[0]?.url).toContain("cursor=cur");
  });
});

describe("the notification calls", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function capture(body: unknown, status = 200) {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(body), { status });
      }),
    );
    return calls;
  }

  it("reads a page of what the person was told of, for the merchant", async () => {
    const calls = capture({
      data: [
        {
          id: "104",
          kind: "review.opened",
          ref: "x",
          created_at: "2026-12-09T10:00:00.000Z",
          read_at: null,
        },
      ],
      next_cursor: "abc",
    });

    const page = await listNotifications(MERCHANT_ID, "cur");

    expect(page.nextCursor).toBe("abc");
    expect(page.data[0]?.kind).toBe("review.opened");
    expect(calls[0]?.url).toContain("/v1/notifications?");
    expect(calls[0]?.url).toContain("cursor=cur");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["x-merchant-id"]).toBe(MERCHANT_ID);
  });

  it("reads the count of unread", async () => {
    capture({ data: { count: 7 } });

    expect(await getUnreadCount(MERCHANT_ID)).toBe(7);
  });

  it("gives up on the count when the API is slow: the request carries a timeout", async () => {
    const calls = capture({ data: { count: 1 } });

    await getUnreadCount(MERCHANT_ID);

    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("does not accept a count that is not a number", async () => {
    capture({ data: { count: "7" } });

    await expect(getUnreadCount(MERCHANT_ID)).rejects.toBeDefined();
  });

  it("marks one read at its own path, and all at theirs, for the merchant", async () => {
    const calls = capture({ data: {} });

    await postNotificationRead(MERCHANT_ID, "104");
    await postNotificationsReadAll(MERCHANT_ID);
    await postNotificationRead(MERCHANT_ID, "../../team");

    expect(
      calls.map((call) => `${call.init.method} ${call.url.replace("http://api.test/v1", "")}`),
    ).toEqual([
      "POST /notifications/104/read",
      "POST /notifications/read-all",
      "POST /notifications/..%2F..%2Fteam/read",
    ]);
  });
});

describe("the questions to the assistants", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function capture(body: unknown, status = 200) {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(body), { status });
      }),
    );
    return calls;
  }

  const SUPPORT = { answer: "Done.", handed_off: false, model: "m", prompt_version: "p" };

  it("puts a support question for the merchant and reads the answer against its shape", async () => {
    const calls = capture({ data: SUPPORT });

    const result = await postSupportQuestion(MERCHANT_ID, "Why?");

    expect(result).toEqual({ ok: true, answer: SUPPORT });
    expect(calls[0]?.url).toBe("http://api.test/v1/support/questions");
    expect(calls[0]?.init.body).toBe(JSON.stringify({ question: "Why?" }));
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["x-merchant-id"]).toBe(MERCHANT_ID);
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("puts a question to the data, with the query and the rows", async () => {
    const report = {
      model: "m",
      prompt_version: "p",
      sql: "SELECT 1",
      declined: false,
      columns: ["n"],
      rows: [[1]],
      truncated: false,
    };
    const calls = capture({ data: report });

    expect(await postReportQuestion(MERCHANT_ID, "How many?")).toEqual({
      ok: true,
      answer: report,
    });
    expect(calls[0]?.url).toBe("http://api.test/v1/reports/questions");
  });

  it.each([
    ["no answer", { data: {} }],
    ["an answer that is not text", { data: { ...SUPPORT, answer: 5 } }],
    ["an empty answer", { data: { ...SUPPORT, answer: "" } }],
    ["not an envelope", null],
  ])("does not hand out %s as an answer", async (_label, body) => {
    capture(body);

    expect(await postSupportQuestion(MERCHANT_ID, "x")).toEqual({
      ok: false,
      status: 0,
      code: "unreadable",
    });
  });

  it("keeps only the status and the code of a refusal", async () => {
    capture({ error: { code: "support_unavailable", message: "words" } }, 503);

    expect(await postSupportQuestion(MERCHANT_ID, "x")).toEqual({
      ok: false,
      status: 503,
      code: "support_unavailable",
    });
  });

  it("waits 45 seconds for a model, not the usual 15", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    capture({ data: SUPPORT });

    await postSupportQuestion(MERCHANT_ID, "x");

    expect(spy).toHaveBeenCalledWith(45_000);
    spy.mockRestore();
  });

  it.each([
    [
      "no columns",
      { data: { model: "m", prompt_version: "p", sql: "x", declined: false, rows: [] } },
    ],
    [
      "rows that are not lists",
      {
        data: {
          model: "m",
          prompt_version: "p",
          sql: "x",
          declined: false,
          columns: [],
          rows: [1],
        },
      },
    ],
    ["not an envelope", []],
  ])("does not hand out %s as a report", async (_label, body) => {
    capture(body);

    expect(await postReportQuestion(MERCHANT_ID, "x")).toEqual({
      ok: false,
      status: 0,
      code: "unreadable",
    });
  });
});

describe("the balance, payout and dispute calls", () => {
  const KEY = "11111111-1111-4111-8111-111111111111";

  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function capture(body: unknown, status = 200) {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(body), { status });
      }),
    );
    return calls;
  }

  const balance = {
    currency: "EUR",
    available_minor: 1000,
    captured_minor: 1500,
    refunded_minor: 200,
    disputed_minor: 200,
    paid_out_minor: 100,
  };

  it("reads the balance for the merchant", async () => {
    const calls = capture({ data: balance });

    expect(await getBalance(MERCHANT_ID)).toEqual(balance);
    expect(calls[0]?.url).toBe("http://api.test/v1/balance");
    expect(new Headers(calls[0]?.init.headers).get("x-merchant-id")).toBe(MERCHANT_ID);
  });

  it("will not take a balance that is not whole numbers", async () => {
    capture({ data: { ...balance, available_minor: 10.5 } });

    await expect(getBalance(MERCHANT_ID)).rejects.toThrow();
  });

  it("reads a page of payouts, with the cursor it was given and the one it gets", async () => {
    const payout = {
      id: "c1a7d3e0-6b52-4e8a-9d14-7f0b2a5c8e11",
      amount_minor: 4000,
      currency: "EUR",
      created_at: "2026-12-10T10:00:00.000Z",
    };
    const calls = capture({ data: [payout], next_cursor: "abc" });

    const page = await listPayouts(MERCHANT_ID, "prev");

    expect(page).toEqual({ data: [payout], nextCursor: "abc" });
    expect(calls[0]?.url).toContain("/v1/payouts");
    expect(calls[0]?.url).toContain("cursor=prev");
  });

  it("reads a page of disputes", async () => {
    const dispute = {
      id: "e3c9f5a2-8d74-4a0c-9f36-9b2d4c7e0a33",
      payment_id: "5b1c0d2e-7a41-4c3b-9f10-2d6e8a4b7c01",
      provider_dispute_id: "dp_1",
      amount_minor: 5000,
      currency: "EUR",
      reason: "fraudulent",
      status: "needs_response",
      evidence_due_by: null,
      created_at: "2026-12-10T10:00:00.000Z",
      updated_at: "2026-12-10T10:00:00.000Z",
    };
    const calls = capture({ data: [dispute], next_cursor: null });

    expect(await listDisputes(MERCHANT_ID)).toEqual({ data: [dispute], nextCursor: null });
    expect(calls[0]?.url).toBe("http://api.test/v1/disputes?limit=25");
  });

  it("will not take a dispute whose payment is not an id, which would make a link of it", async () => {
    capture({
      data: [
        {
          id: "e3c9f5a2-8d74-4a0c-9f36-9b2d4c7e0a33",
          payment_id: "../../account",
          provider_dispute_id: "dp_1",
          amount_minor: 5000,
          currency: "EUR",
          reason: "fraudulent",
          status: "needs_response",
          evidence_due_by: null,
          created_at: "2026-12-10T10:00:00.000Z",
          updated_at: "2026-12-10T10:00:00.000Z",
        },
      ],
      next_cursor: null,
    });

    await expect(listDisputes(MERCHANT_ID)).rejects.toThrow();
  });

  it("asks for a payout with the amount, the merchant and the key, and says only whether it was made", async () => {
    const calls = capture({ data: { id: "x" } }, 201);

    expect(await postPayout(MERCHANT_ID, 1050, KEY)).toEqual({ ok: true });

    expect(calls[0]?.url).toBe("http://api.test/v1/payouts");
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ amount_minor: 1050 });
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get("idempotency-key")).toBe(KEY);
    expect(headers.get("x-merchant-id")).toBe(MERCHANT_ID);
    expect(headers.get("authorization")).toBe("Bearer test-token");
  });

  it("reports a refusal by its status and code alone", async () => {
    capture({ error: { code: "insufficient_balance", message: "<b>no</b>" } }, 422);

    expect(await postPayout(MERCHANT_ID, 1050, KEY)).toEqual({
      ok: false,
      status: 422,
      code: "insufficient_balance",
    });
  });

  it("reports an answer that never came as status 0, because the payout may exist", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("reset");
      }),
    );

    expect(await postPayout(MERCHANT_ID, 1050, KEY)).toEqual({
      ok: false,
      status: 0,
      code: "network",
    });
  });

  it("sends an expired session to sign-in", async () => {
    capture({ error: { code: "unauthenticated", message: "no" } }, 401);

    await expect(postPayout(MERCHANT_ID, 1050, KEY)).rejects.toBeInstanceOf(UnauthorizedError);
  });
});
