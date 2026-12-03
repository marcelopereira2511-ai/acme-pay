import "server-only";

import { CappedMap, createChallenge, randomInt } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { deriveHmacKeySecret, verify } from "altcha-lib/frameworks/shared";
import type { Store } from "altcha-lib/frameworks/types";
import type { Challenge } from "altcha-lib/types";
import { Redis } from "ioredis";
import { getAltchaSecret, getSpentStoreUrl } from "./env";
import { redisSpentStore } from "./spent-store";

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
// Without Redis (the laptop), the most recent solved challenges are remembered in
// this process, so none is accepted twice; one that falls out has long expired.
// Only a verified solution is written, so filling this takes as many solved
// challenges as it holds.
const SPENT_CHALLENGES_KEPT = 10_000;
// A spent mark outlives the challenge's own expiry by a margin for clock drift.
const SPENT_MARK_MARGIN_MS = 60 * MS_PER_SECOND;
const REDIS_CONNECT_TIMEOUT_MS = 2000;
const REDIS_COMMAND_TIMEOUT_MS = 1000;
const REDIS_RECONNECT_STEP_MS = 200;
const REDIS_RECONNECT_MAX_MS = 2000;

export interface ProofOptions {
  readonly secret: string;
  readonly ttlMs: number;
  readonly cost: number;
  readonly counterMin: number;
  readonly counterMax: number;
  /** For tests: the clock a challenge's expiry is counted from. */
  readonly now?: () => number;
  /** Where spent challenges are remembered. In this process unless given. */
  readonly spent?: Store;
}

export interface ProofService {
  createChallenge(): Promise<Challenge>;
  /** True only for a solution of a challenge this service issued, unexpired and unused. */
  verify(payload: unknown): Promise<boolean>;
}

/**
 * Issues challenges and checks solutions. Used challenges are remembered in the
 * store it is given: Redis in the cloud, shared by every instance, or this
 * process on the laptop (ADR 0021).
 */
export function createProofService(options: ProofOptions): ProofService {
  if (options.secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`The proof-of-work secret must be at least ${MIN_SECRET_LENGTH} characters`);
  }
  const now = options.now ?? Date.now;
  const spent = options.spent ?? new CappedMap<string, boolean>({ maxSize: SPENT_CHALLENGES_KEPT });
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
      const result = await verify(payload, deriveKey, options.secret, await keySecret, spent).catch(
        () => undefined,
      );
      return result?.error === null && result.verification?.verified === true;
    },
  };
}

let service: ProofService | undefined;

function spentStore(): Store | undefined {
  const url = getSpentStoreUrl();
  if (url === undefined) {
    return undefined;
  }
  // A command waits for the first connection (the offline queue), so a new
  // instance does not refuse its first sign-in, but never longer than the
  // timeouts: a refused sign-in is better than one that hangs.
  const client = new Redis(url, {
    enableOfflineQueue: true,
    maxRetriesPerRequest: 1,
    connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
    commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
    retryStrategy: (attempt) => Math.min(attempt * REDIS_RECONNECT_STEP_MS, REDIS_RECONNECT_MAX_MS),
  });
  // Without a listener an unreachable Redis would crash the process; the failed
  // command already refuses the sign-in. The error itself is never logged: it
  // can carry the address and the password.
  client.on("error", () => {});
  return redisSpentStore(client, CHALLENGE_TTL_MS + SPENT_MARK_MARGIN_MS);
}

function loginProof(): ProofService {
  service ??= createProofService({
    spent: spentStore(),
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
