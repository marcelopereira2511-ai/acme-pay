import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createProofService } from "../lib/altcha";
import { getAltchaSecret, getSpentStoreUrl } from "../lib/env";
import { redisSpentStore } from "../lib/spent-store";

const SECRET = "a-test-secret-that-is-at-least-thirty-two-characters-long";
// Cheap enough that a test solves it in milliseconds; the real cost is set in the module.
const CHEAP = { cost: 10, counterMin: 5, counterMax: 20 };

function service(overrides: Partial<Parameters<typeof createProofService>[0]> = {}) {
  return createProofService({ secret: SECRET, ttlMs: 60_000, ...CHEAP, ...overrides });
}

async function solved(proof: ReturnType<typeof service>): Promise<string> {
  const challenge = await proof.createChallenge();
  const solution = await solveChallenge({ challenge, deriveKey });
  if (solution === null) {
    throw new Error("the test challenge was not solved");
  }
  return Buffer.from(JSON.stringify({ challenge, solution })).toString("base64");
}

describe("a proof of work for signing in", () => {
  it("accepts a solved challenge", async () => {
    const proof = service();

    expect(await proof.verify(await solved(proof))).toBe(true);
  });

  it("accepts it only once, so a recorded request cannot be replayed", async () => {
    const proof = service();
    const payload = await solved(proof);

    expect(await proof.verify(payload)).toBe(true);
    expect(await proof.verify(payload)).toBe(false);
  });

  it("does not spend a challenge on a payload that fails", async () => {
    const proof = service();
    const challenge = await proof.createChallenge();
    const solution = await solveChallenge({ challenge, deriveKey });
    const wrong = Buffer.from(
      JSON.stringify({ challenge, solution: { ...solution, derivedKey: "ff".repeat(32) } }),
    ).toString("base64");
    const right = Buffer.from(JSON.stringify({ challenge, solution })).toString("base64");

    expect(await proof.verify(wrong)).toBe(false);
    expect(await proof.verify(right)).toBe(true);
  });

  it("refuses a challenge that has expired", async () => {
    // Issued by a clock two minutes behind, with a one-minute life: already over.
    const proof = service({ ttlMs: 60_000, now: () => Date.now() - 120_000 });
    const payload = await solved(proof);

    expect(await proof.verify(payload)).toBe(false);
  });

  it("refuses a challenge signed with another secret", async () => {
    const other = service({ secret: "another-secret-that-is-also-thirty-two-characters-long" });

    expect(await service().verify(await solved(other))).toBe(false);
  });

  it("refuses a challenge whose parameters were changed to make it cheaper", async () => {
    const proof = service();
    const challenge = await proof.createChallenge();
    const solution = await solveChallenge({ challenge, deriveKey });
    const cheaper = { ...challenge, parameters: { ...challenge.parameters, cost: 1 } };
    const payload = Buffer.from(JSON.stringify({ challenge: cheaper, solution })).toString(
      "base64",
    );

    expect(await proof.verify(payload)).toBe(false);
  });

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["an empty string", ""],
    ["text that is not base64 JSON", "not a payload"],
    ["a number", 7],
    ["JSON with no challenge", Buffer.from("{}").toString("base64")],
  ])("refuses %s", async (_name, payload) => {
    expect(await service().verify(payload)).toBe(false);
  });

  it("does not let a short secret be used", () => {
    expect(() => createProofService({ secret: "short", ttlMs: 1000, ...CHEAP })).toThrow(
      /at least 32/,
    );
  });

  it("issues a different challenge every time", async () => {
    const proof = service();

    const first = await proof.createChallenge();
    const second = await proof.createChallenge();

    expect(first.parameters.nonce).not.toBe(second.parameters.nonce);
  });
});

describe("spent challenges shared between instances", () => {
  /** Stands in for Redis's SET … NX PX: one map shared by every "instance". */
  function sharedRedis() {
    const keys = new Map<string, number>();
    const calls: unknown[][] = [];
    return {
      calls,
      client: {
        async set(key: string, _value: string, _mode: "PX", ttlMs: number, _nx: "NX") {
          calls.push([key, ttlMs]);
          if (keys.has(key)) {
            return null;
          }
          keys.set(key, ttlMs);
          return "OK";
        },
      },
    };
  }

  it("a challenge solved once is refused by another instance", async () => {
    const redis = sharedRedis();
    const first = service({ spent: redisSpentStore(redis.client, 360_000) });
    const second = service({ spent: redisSpentStore(redis.client, 360_000) });
    const payload = await solved(first);

    expect(await first.verify(payload)).toBe(true);
    expect(await second.verify(payload)).toBe(false);
    expect(redis.calls[0]?.[0]).toMatch(/^altcha:spent:/);
    expect(redis.calls[0]?.[1]).toBe(360_000);
  });

  it("refuses sign-in when Redis cannot be reached, rather than skip the check", async () => {
    const down = {
      set: async () => {
        throw new Error("Connection is closed.");
      },
    };
    const proof = service({ spent: redisSpentStore(down, 360_000) });

    expect(await proof.verify(await solved(proof))).toBe(false);
  });
});

describe("proof-of-work settings in the cloud", () => {
  const strong = "a-real-secret-that-is-at-least-forty-eight-characters-long-0123";

  it("refuses the public local default secret in the cloud, and accepts it locally", () => {
    const local = "altcha_hmac_secret_local_only_0123456789";
    expect(() => getAltchaSecret({ RUNTIME: "cloud", ALTCHA_HMAC_SECRET: local })).toThrow(
      "public local default",
    );
    expect(getAltchaSecret({ ALTCHA_HMAC_SECRET: local })).toBe(local);
    expect(getAltchaSecret({ RUNTIME: "cloud", ALTCHA_HMAC_SECRET: strong })).toBe(strong);
  });

  it("needs Redis over TLS in the cloud, and nothing on the laptop", () => {
    expect(getSpentStoreUrl({})).toBeUndefined();
    expect(() => getSpentStoreUrl({ RUNTIME: "cloud" })).toThrow("required in the cloud");
    expect(() => getSpentStoreUrl({ RUNTIME: "cloud", REDIS_URL: "redis://r:6379" })).toThrow(
      "TLS",
    );
    expect(getSpentStoreUrl({ RUNTIME: "cloud", REDIS_URL: "rediss://r:6380" })).toBe(
      "rediss://r:6380",
    );
    expect(() => getSpentStoreUrl({ REDIS_URL: "http://r" })).toThrow("REDIS_URL");
  });
});

describe("the dashboard on Cloud Run", () => {
  it("applies the cloud checks even without RUNTIME, and refuses RUNTIME=local", () => {
    expect(() => getSpentStoreUrl({ K_SERVICE: "acme-pay-web" })).toThrow("required in the cloud");
    expect(() => getSpentStoreUrl({ K_SERVICE: "acme-pay-web", RUNTIME: "local" })).toThrow(
      "RUNTIME",
    );
  });

  it("refuses a short secret in the cloud", () => {
    const short = "x".repeat(40);
    expect(() => getAltchaSecret({ RUNTIME: "cloud", ALTCHA_HMAC_SECRET: short })).toThrow(
      "at least 48",
    );
    expect(getAltchaSecret({ ALTCHA_HMAC_SECRET: short })).toBe(short);
  });
});
