import { describe, expect, test } from "vitest";
import {
  AgentsFailedError,
  AgentsUnavailableError,
  createAgentsClient,
} from "../src/api/agents-client.ts";
import { loadApiConfig } from "../src/api/config.ts";

const QUESTION = {
  question: "status?",
  userToken: "the-persons-jwt",
  merchantId: "00000000-0000-4000-8000-000000000001",
};
const REPLY = {
  answer: "Paid.",
  handed_off: false,
  handoff_reason: null,
  model: "gemini-test",
  prompt_version: "support-2026-12-03",
};

function recording(answer: (url: string) => Response | Promise<Response>) {
  const calls: Array<{ url: string; headers: Headers; body: unknown }> = [];
  const fake = (async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({
      url: String(url),
      headers: new Headers(init.headers),
      body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    return answer(String(url));
  }) as typeof fetch;
  return { fake, calls };
}

describe("the API's client of the agents service", () => {
  test("sends the question with the person's token and merchant, and its own token", async () => {
    const { fake, calls } = recording(() => Response.json(REPLY));
    const client = createAgentsClient({
      url: "http://agents:8090/",
      credentials: { kind: "token", token: "shared-token-of-24-characters" },
      timeoutMs: 1000,
      fetch: fake,
    });

    expect(await client.ask(QUESTION)).toEqual(REPLY);
    expect(calls[0]?.url).toBe("http://agents:8090/support/answer");
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer shared-token-of-24-characters");
    expect(calls[0]?.headers.get("x-user-token")).toBe("the-persons-jwt");
    expect(calls[0]?.headers.get("x-merchant-id")).toBe(QUESTION.merchantId);
    expect(calls[0]?.body).toEqual({ question: "status?" });
  });

  test("in the cloud it asks the metadata server for an identity token for the agents' address, once", async () => {
    const { fake, calls } = recording((url) =>
      url.startsWith("http://metadata")
        ? new Response("eyJ.identity.token\n")
        : Response.json(REPLY),
    );
    let now = 0;
    const client = createAgentsClient({
      url: "https://acme-pay-agents-1.europe-west4.run.app",
      credentials: { kind: "google" },
      timeoutMs: 1000,
      fetch: fake,
      now: () => now,
    });

    await client.ask(QUESTION);
    now = 10 * 60 * 1000;
    await client.ask(QUESTION);

    const metadata = calls.filter((call) => call.url.startsWith("http://metadata"));
    expect(metadata).toHaveLength(1);
    expect(metadata[0]?.url).toContain(
      "audience=https%3A%2F%2Facme-pay-agents-1.europe-west4.run.app",
    );
    expect(metadata[0]?.headers.get("metadata-flavor")).toBe("Google");
    expect(calls.at(-1)?.headers.get("authorization")).toBe("Bearer eyJ.identity.token");
  });

  test("a 503 or a network failure is 'unavailable'; anything else is 'failed'", async () => {
    const make = (answer: () => Response | Promise<Response>) =>
      createAgentsClient({
        url: "http://agents:8090",
        credentials: { kind: "token", token: "shared-token-of-24-characters" },
        timeoutMs: 1000,
        fetch: recording(answer).fake,
      });

    await expect(make(() => new Response(null, { status: 503 })).ask(QUESTION)).rejects.toThrow(
      AgentsUnavailableError,
    );
    await expect(
      make(() => Promise.reject(new TypeError("fetch failed"))).ask(QUESTION),
    ).rejects.toThrow(AgentsUnavailableError);
    await expect(make(() => new Response("boom", { status: 502 })).ask(QUESTION)).rejects.toThrow(
      AgentsFailedError,
    );
    await expect(make(() => Response.json({ answer: "" })).ask(QUESTION)).rejects.toThrow(
      AgentsFailedError,
    );
  });
});

describe("the API's settings for the agents service", () => {
  const base = {
    DATABASE_URL: "postgres://acme_app:pw@localhost:5432/acme_pay",
    REDIS_URL: "redis://localhost:6379",
    AUTH_ISSUER: "https://abc.supabase.co/auth/v1",
    AUTH_JWKS_URL: "https://abc.supabase.co/auth/v1/.well-known/jwks.json",
    STRIPE_SECRET_KEY: "sk_test_abc123",
    PUBLIC_WEB_URL: "http://localhost:3000",
    WEBHOOK_SIGNING_KEY: "local-webhook-signing-key-not-a-secret-0123456789",
  };

  test("is optional, and on the laptop needs a token with it", () => {
    expect(loadApiConfig(base).AGENTS_URL).toBeUndefined();
    expect(() => loadApiConfig({ ...base, AGENTS_URL: "http://agents:8090" })).toThrow(
      "AGENTS_TOKEN",
    );
  });

  test("in the cloud is https and uses the API's identity, never a token", () => {
    const cloud = {
      ...base,
      RUNTIME: "cloud",
      REDIS_URL: "rediss://r:6380",
      WEBHOOK_SIGNING_KEY: Buffer.alloc(32, 5).toString("base64"),
      SESSION_MAX_AGE_SECONDS: "43200",
    };
    expect(() => loadApiConfig({ ...cloud, AGENTS_URL: "http://agents.run.app" })).toThrow(
      "AGENTS_URL",
    );
    expect(() =>
      loadApiConfig({
        ...cloud,
        AGENTS_URL: "https://agents.run.app",
        AGENTS_TOKEN: "shared-token-of-24-characters",
      }),
    ).toThrow("AGENTS_TOKEN");
    expect(loadApiConfig({ ...cloud, AGENTS_URL: "https://agents.run.app" }).AGENTS_URL).toBe(
      "https://agents.run.app",
    );
  });
});
