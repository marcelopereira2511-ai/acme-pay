import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createProofService } from "../lib/altcha";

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
