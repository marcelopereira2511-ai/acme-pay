import "server-only";

import { CappedMap, createChallenge, randomInt } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { deriveHmacKeySecret, verify } from "altcha-lib/frameworks/shared";
import type { Challenge } from "altcha-lib/types";
import { getAltchaSecret } from "./env";

// The proof of work in front of sign-in (threat model W11, ADR 0021). A guess at a
// password now costs the guesser a few seconds of computing, which is nothing to
// a person and a real price at the volume of credential stuffing. It is not a
// rate limit: Supabase's own limits still apply behind it.
const ALGORITHM = "PBKDF2/SHA-256";
const MIN_SECRET_LENGTH = 32;
const MS_PER_SECOND = 1000;
// Long enough to read the page and type a password, short enough that a stockpile of
// solved challenges goes stale.
const CHALLENGE_TTL_MS = 5 * 60 * MS_PER_SECOND;
// What the browser has to do: derive keys until one fits, trying counters from the
// low end. The server chose the counter, so it checks the answer with one HMAC.
const COST = 5_000;
const COUNTER_MIN = 2_500;
const COUNTER_MAX = 5_000;
// The most recent solved challenges are remembered, so none is accepted twice; one
// that falls out has long expired. Only a verified solution is written, so filling
// this takes as many solved challenges as it holds.
const SPENT_CHALLENGES_KEPT = 10_000;

export interface ProofOptions {
  readonly secret: string;
  readonly ttlMs: number;
  readonly cost: number;
  readonly counterMin: number;
  readonly counterMax: number;
  /** For tests: the clock a challenge's expiry is counted from. */
  readonly now?: () => number;
}

export interface ProofService {
  createChallenge(): Promise<Challenge>;
  /** True only for a solution of a challenge this service issued, unexpired and unused. */
  verify(payload: unknown): Promise<boolean>;
}

/**
 * Issues challenges and checks solutions. The memory of used challenges is in this
 * process, so with several instances a solved challenge could be used once on each;
 * a shared store is part of the cloud deployment (ADR 0021).
 */
export function createProofService(options: ProofOptions): ProofService {
  if (options.secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`The proof-of-work secret must be at least ${MIN_SECRET_LENGTH} characters`);
  }
  const now = options.now ?? Date.now;
  const spent = new CappedMap<string, boolean>({ maxSize: SPENT_CHALLENGES_KEPT });
  const keySecret = deriveHmacKeySecret(options.secret);

  return {
    async createChallenge() {
      return createChallenge({
        algorithm: ALGORITHM,
        cost: options.cost,
        counter: randomInt(options.counterMin, options.counterMax),
        deriveKey,
        expiresAt: new Date(now() + options.ttlMs),
        hmacSignatureSecret: options.secret,
        hmacKeySignatureSecret: await keySecret,
      });
    },
    async verify(payload) {
      if (typeof payload !== "string" || payload === "") {
        return false;
      }
      const result = await verify(
        payload,
        deriveKey,
        options.secret,
        await keySecret,
        spent,
      ).catch(() => undefined);
      return result?.error === null && result.verification?.verified === true;
    },
  };
}

let service: ProofService | undefined;

function loginProof(): ProofService {
  service ??= createProofService({
    secret: getAltchaSecret(),
    ttlMs: CHALLENGE_TTL_MS,
    cost: COST,
    counterMin: COUNTER_MIN,
    counterMax: COUNTER_MAX,
  });
  return service;
}

export function createLoginChallenge(): Promise<Challenge> {
  return loginProof().createChallenge();
}

export function verifyLoginProof(payload: unknown): Promise<boolean> {
  return loginProof().verify(payload);
}
