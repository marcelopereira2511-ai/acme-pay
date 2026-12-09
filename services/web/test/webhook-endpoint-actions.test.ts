import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const navigation = vi.hoisted(() => ({
  redirect: vi.fn((to: string): never => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  }),
}));
vi.mock("next/navigation", () => navigation);
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock("next/cache", () => cache);

const MERCHANT = "00000000-0000-4000-8000-000000000001";
const ENDPOINT = "c0a80001-1111-4111-8111-aaaaaaaaaa01";
const DELIVERY = "d0a80001-0000-4000-8000-000000000001";
const SECRET = `whsec_${"A".repeat(43)}=`;

const api = vi.hoisted(() => ({
  postWebhookEndpoint: vi.fn(),
  patchWebhookEndpoint: vi.fn(),
  postEndpointRotation: vi.fn(),
  deleteWebhookEndpoint: vi.fn(),
  postEndpointTest: vi.fn(),
  postDeliveryResend: vi.fn(),
  UnauthorizedError: class UnauthorizedError extends Error {},
}));
vi.mock("../lib/api/client", () => api);
vi.mock("../lib/api/session", () => ({
  requireActive: async () => ({ merchant: { merchant_id: MERCHANT, role: "owner" } }),
}));

import {
  addEndpoint,
  removeEndpoint,
  resendDelivery,
  rotateEndpointSecret,
  sendEndpointTest,
  setEndpointEnabled,
} from "../lib/webhook-endpoint-actions";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

const MADE = { ok: true, endpointId: ENDPOINT, secret: SECRET, secretVersion: 1 };

beforeEach(() => {
  vi.clearAllMocks();
  api.postWebhookEndpoint.mockResolvedValue(MADE);
  api.postEndpointRotation.mockResolvedValue({ ...MADE, secretVersion: 2 });
  for (const name of [
    "patchWebhookEndpoint",
    "deleteWebhookEndpoint",
    "postEndpointTest",
    "postDeliveryResend",
  ] as const) {
    api[name].mockResolvedValue({ ok: true });
  }
});

describe("adding an endpoint", () => {
  it("asks for the merchant of the session, with the trimmed address, and hands back the secret once", async () => {
    const state = await addEndpoint(MERCHANT, form({ url: "  https://hooks.example.com/in  " }));

    expect(state).toEqual({
      done: true,
      secret: { endpointId: ENDPOINT, secret: SECRET, version: 1 },
    });
    expect(api.postWebhookEndpoint).toHaveBeenCalledWith(MERCHANT, "https://hooks.example.com/in");
    expect(cache.revalidatePath).toHaveBeenCalledWith("/endpoints", "layout");
  });

  it("refuses to act for a merchant the session has moved away from, before asking the API", async () => {
    const state = await addEndpoint(
      "99999999-9999-4999-8999-999999999999",
      form({ url: "https://hooks.example.com/in" }),
    );

    expect(state.error).toMatch(/different merchant/i);
    expect(api.postWebhookEndpoint).not.toHaveBeenCalled();
  });

  it.each([
    ["no address", {}],
    ["an empty address", { url: "" }],
    ["an address with a space", { url: "https://hooks.example.com/a b" }],
    ["a word", { url: "hooks" }],
  ])("refuses %s before it asks the API anything", async (_label, fields) => {
    const state = await addEndpoint(MERCHANT, form(fields));

    expect(state.error).toMatch(/address/i);
    expect(api.postWebhookEndpoint).not.toHaveBeenCalled();
  });

  it("sends the person to enter a code when the second factor is missing or old, and back here", async () => {
    api.postWebhookEndpoint.mockResolvedValue({ ok: false, status: 403, code: "step_up_required" });

    await expect(
      addEndpoint(MERCHANT, form({ url: "https://hooks.example.com/in" })),
    ).rejects.toMatchObject({ to: "/step-up?next=%2Fendpoints" });
  });

  it("sends a refused session to sign in", async () => {
    api.postWebhookEndpoint.mockRejectedValue(new api.UnauthorizedError());

    await expect(
      addEndpoint(MERCHANT, form({ url: "https://hooks.example.com/in" })),
    ).rejects.toMatchObject({ to: "/login" });
  });

  it.each([
    [422, "invalid_endpoint_url", /cannot be used/i, false],
    [409, "endpoint_limit", /five/i, true],
    [403, "demo_read_only", /demo/i, true],
    [500, "internal", /try again/i, false],
  ])(
    "says what %i %s means, in its own words, without the address",
    async (status, code, pattern, stale) => {
      api.postWebhookEndpoint.mockResolvedValue({ ok: false, status, code });

      const state = await addEndpoint(MERCHANT, form({ url: "https://secret.example.com/path" }));

      expect(state.error).toMatch(pattern);
      expect(state.error).not.toContain("secret.example.com");
      expect(state.stale === true).toBe(stale);
      expect(state.secret).toBeUndefined();
      expect(cache.revalidatePath).toHaveBeenCalledTimes(stale ? 1 : 0);
    },
  );
});

describe("the other changes", () => {
  it("turns an endpoint off and on", async () => {
    expect(await setEndpointEnabled(MERCHANT, ENDPOINT, false)).toEqual({ done: true });
    expect(api.patchWebhookEndpoint).toHaveBeenCalledWith(MERCHANT, ENDPOINT, { enabled: false });
    await setEndpointEnabled(MERCHANT, ENDPOINT, true);
    expect(api.patchWebhookEndpoint).toHaveBeenLastCalledWith(MERCHANT, ENDPOINT, {
      enabled: true,
    });
    expect(cache.revalidatePath).toHaveBeenCalledWith("/endpoints", "layout");
  });

  it("rotates the secret and hands the new one back once", async () => {
    const state = await rotateEndpointSecret(MERCHANT, ENDPOINT);

    expect(state).toEqual({
      done: true,
      secret: { endpointId: ENDPOINT, secret: SECRET, version: 2 },
    });
    expect(api.postEndpointRotation).toHaveBeenCalledWith(MERCHANT, ENDPOINT);
  });

  it("removes an endpoint, sends a test and resends a delivery", async () => {
    expect(await removeEndpoint(MERCHANT, ENDPOINT)).toEqual({ done: true });
    expect(await sendEndpointTest(MERCHANT, ENDPOINT)).toEqual({ done: true });
    expect(await resendDelivery(MERCHANT, ENDPOINT, DELIVERY)).toEqual({ done: true });

    expect(api.deleteWebhookEndpoint).toHaveBeenCalledWith(MERCHANT, ENDPOINT);
    expect(api.postEndpointTest).toHaveBeenCalledWith(MERCHANT, ENDPOINT);
    expect(api.postDeliveryResend).toHaveBeenCalledWith(MERCHANT, DELIVERY);
  });

  it.each([
    ["turning off", () => setEndpointEnabled(MERCHANT, "nope", false)],
    ["rotating", () => rotateEndpointSecret(MERCHANT, "nope")],
    ["removing", () => removeEndpoint(MERCHANT, "nope")],
    ["testing", () => sendEndpointTest(MERCHANT, "nope")],
    ["resending", () => resendDelivery(MERCHANT, ENDPOINT, "nope")],
    [
      "resending from an endpoint that is not one",
      () => resendDelivery(MERCHANT, "nope", DELIVERY),
    ],
  ])("%s with an id that is not an id asks the API nothing", async (_label, call) => {
    const state = await call();

    expect(state.error).toBeDefined();
    for (const name of [
      "patchWebhookEndpoint",
      "postEndpointRotation",
      "deleteWebhookEndpoint",
      "postEndpointTest",
      "postDeliveryResend",
    ] as const) {
      expect(api[name]).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["turning off", () => setEndpointEnabled(MERCHANT, ENDPOINT, false), "patchWebhookEndpoint"],
    ["rotating", () => rotateEndpointSecret(MERCHANT, ENDPOINT), "postEndpointRotation"],
    ["removing", () => removeEndpoint(MERCHANT, ENDPOINT), "deleteWebhookEndpoint"],
  ] as const)(
    "%s without a recent second factor sends the person to enter a code",
    async (_label, call, name) => {
      api[name].mockResolvedValue({ ok: false, status: 403, code: "step_up_required" });

      await expect(call()).rejects.toMatchObject({ to: "/step-up?next=%2Fendpoints" });
    },
  );

  it("an endpoint removed by someone else is a stale page: shown as it is now", async () => {
    api.postEndpointTest.mockResolvedValue({ ok: false, status: 404, code: "not_found" });

    const state = await sendEndpointTest(MERCHANT, ENDPOINT);

    expect(state).toMatchObject({ stale: true });
    expect(state.error).toMatch(/not found/i);
    expect(cache.revalidatePath).toHaveBeenCalledWith("/endpoints", "layout");
  });

  it("an endpoint that is busy is an error to show, and the page is not stale", async () => {
    api.deleteWebhookEndpoint.mockResolvedValue({ ok: false, status: 503, code: "endpoint_busy" });

    const state = await removeEndpoint(MERCHANT, ENDPOINT);

    expect(state.error).toMatch(/try again/i);
    expect(state.stale).toBeUndefined();
  });

  it("never puts a secret in an answer that is not a success", async () => {
    api.postEndpointRotation.mockResolvedValue({ ok: false, status: 500, code: "internal" });

    const state = await rotateEndpointSecret(MERCHANT, ENDPOINT);

    expect(JSON.stringify(state)).not.toContain("whsec_");
  });
});

describe("an answer that was lost", () => {
  it.each(["unreadable", "network"])(
    "after %s the page is refreshed and the person is told the change may have been made",
    async (code) => {
      api.postWebhookEndpoint.mockResolvedValue({ ok: false, status: 0, code });

      const state = await addEndpoint(MERCHANT, form({ url: "https://hooks.example.com/in" }));

      expect(state.error).toMatch(/may have been made/i);
      expect(state.stale).toBe(true);
      expect(state.secret).toBeUndefined();
      expect(cache.revalidatePath).toHaveBeenCalledWith("/endpoints", "layout");
    },
  );

  it("after a lost rotation too", async () => {
    api.postEndpointRotation.mockResolvedValue({ ok: false, status: 0, code: "unreadable" });

    const state = await rotateEndpointSecret(MERCHANT, ENDPOINT);

    expect(state).toMatchObject({ stale: true });
    expect(cache.revalidatePath).toHaveBeenCalledTimes(1);
  });
});
