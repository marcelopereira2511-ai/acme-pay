import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { HttpError } from "../shared/errors.ts";

/**
 * What a question to a model may cost (R1 of the final audit, ADR 0046). A question is a call to a
 * paid model, so each person and each merchant has a daily allowance, one question of a person runs
 * at a time, and when the counters cannot be reached nothing is asked: unlike the request rate
 * limit, which lets a request through uncounted, this one refuses, because what it protects is
 * money.
 */

export interface AiLimits {
  /** Questions one person may ask in a UTC day, to both assistants together. */
  readonly perUserPerDay: number;
  /** Questions one merchant's people may ask in a UTC day, together. */
  readonly perMerchantPerDay: number;
  /** How long a question may hold its person's lock if it never lets go (a crashed process). */
  readonly inFlightSeconds: number;
}

export const AI_LIMITS: AiLimits = {
  perUserPerDay: 100,
  perMerchantPerDay: 300,
  inFlightSeconds: 60,
};

export type Refusal = "user_daily" | "merchant_daily" | "in_progress" | "unavailable";

export type Reservation =
  | { readonly ok: true; readonly release: () => Promise<void> }
  | { readonly ok: false; readonly reason: Refusal; readonly retryAfterSeconds: number };

export interface Asker {
  readonly userId: string;
  readonly merchantId: string;
}

export interface AiBudget {
  /**
   * Counts one question and takes the person's lock, or says why not. A refusal counts nothing. A
   * question that fails is still counted (it was paid for), and its lock is let go with `release`.
   */
  reserve(asker: Asker): Promise<Reservation>;
}

const MILLISECONDS_PER_SECOND = 1000;
/** A day's counter outlives its day a little, so a clock a minute off never reads a fresh one. */
const DAY_KEY_GRACE_SECONDS = 3600;
const IN_PROGRESS_RETRY_SECONDS = 5;
const UNAVAILABLE_RETRY_SECONDS = 30;
const KEY_PREFIX = "acme-pay:ai";

function dayOf(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** Seconds from `at` to the next 00:00 UTC, when every counter starts again. */
export function secondsUntilNextUtcDay(at: Date): number {
  const nextMidnight = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1);
  return Math.ceil((nextMidnight - at.getTime()) / MILLISECONDS_PER_SECOND);
}

function refusal(reason: Refusal, retryAfterSeconds: number): Reservation {
  return { ok: false, reason, retryAfterSeconds };
}

/** The same rules in this process: for tests, and wrong for more than one instance. */
export function memoryAiBudget(limits: AiLimits, now: () => Date = () => new Date()): AiBudget {
  const counts = new Map<string, number>();
  const locks = new Map<string, symbol>();
  return {
    async reserve({ userId, merchantId }) {
      const at = now();
      const day = dayOf(at);
      const tomorrow = secondsUntilNextUtcDay(at);
      if (locks.has(userId)) {
        return refusal("in_progress", IN_PROGRESS_RETRY_SECONDS);
      }
      const userKey = `${day}|user|${userId}`;
      const merchantKey = `${day}|merchant|${merchantId}`;
      if ((counts.get(userKey) ?? 0) >= limits.perUserPerDay) {
        return refusal("user_daily", tomorrow);
      }
      if ((counts.get(merchantKey) ?? 0) >= limits.perMerchantPerDay) {
        return refusal("merchant_daily", tomorrow);
      }
      counts.set(userKey, (counts.get(userKey) ?? 0) + 1);
      counts.set(merchantKey, (counts.get(merchantKey) ?? 0) + 1);
      const mine = Symbol(userId);
      locks.set(userId, mine);
      return {
        ok: true,
        release: async () => {
          if (locks.get(userId) === mine) {
            locks.delete(userId);
          }
        },
      };
    },
  };
}

/** What is used when no counters are configured: every question is refused. */
export function unavailableAiBudget(): AiBudget {
  return {
    reserve: async () => refusal("unavailable", UNAVAILABLE_RETRY_SECONDS),
  };
}

// Takes the person's lock, then checks both daily counters, then counts both: one step, so many
// instances asking at once can never let through more than the allowance. A refusal lets the lock
// go again and counts nothing.
const RESERVE_SCRIPT = `
if not redis.call('SET', KEYS[3], ARGV[5], 'NX', 'EX', ARGV[4]) then
  return 'busy'
end
local user = tonumber(redis.call('GET', KEYS[1]) or '0')
if user >= tonumber(ARGV[1]) then
  redis.call('DEL', KEYS[3])
  return 'user'
end
local merchant = tonumber(redis.call('GET', KEYS[2]) or '0')
if merchant >= tonumber(ARGV[2]) then
  redis.call('DEL', KEYS[3])
  return 'merchant'
end
if redis.call('INCR', KEYS[1]) == 1 then redis.call('EXPIRE', KEYS[1], ARGV[3]) end
if redis.call('INCR', KEYS[2]) == 1 then redis.call('EXPIRE', KEYS[2], ARGV[3]) end
return 'ok'
`;

// Lets the lock go only if it is still this question's, so a question that outlived its lock does
// not free the lock of the one that came after it.
const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

/** Counters shared by every instance, in the Redis the rate limits use. Fails closed. */
export function redisAiBudget(
  redis: Redis,
  limits: AiLimits,
  now: () => Date = () => new Date(),
): AiBudget {
  return {
    async reserve({ userId, merchantId }) {
      const at = now();
      const day = dayOf(at);
      const tomorrow = secondsUntilNextUtcDay(at);
      const token = randomUUID();
      const busyKey = `${KEY_PREFIX}:busy:${userId}`;
      let verdict: unknown;
      try {
        verdict = await redis.eval(
          RESERVE_SCRIPT,
          3,
          `${KEY_PREFIX}:day:${day}:user:${userId}`,
          `${KEY_PREFIX}:day:${day}:merchant:${merchantId}`,
          busyKey,
          limits.perUserPerDay,
          limits.perMerchantPerDay,
          tomorrow + DAY_KEY_GRACE_SECONDS,
          limits.inFlightSeconds,
          token,
        );
      } catch {
        return refusal("unavailable", UNAVAILABLE_RETRY_SECONDS);
      }
      switch (verdict) {
        case "ok":
          return {
            ok: true,
            release: async () => {
              try {
                await redis.eval(RELEASE_SCRIPT, 1, busyKey, token);
              } catch {
                // The lock expires by itself after `inFlightSeconds`: a failed release only delays
                // the person's next question, and must not turn an answer into an error.
              }
            },
          };
        case "busy":
          return refusal("in_progress", IN_PROGRESS_RETRY_SECONDS);
        case "user":
          return refusal("user_daily", tomorrow);
        case "merchant":
          return refusal("merchant_daily", tomorrow);
        default:
          return refusal("unavailable", UNAVAILABLE_RETRY_SECONDS);
      }
    },
  };
}

const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVICE_UNAVAILABLE = 503;

/** What a refused reservation means to the caller: a status, a code the dashboard has words for. */
export function budgetRefusal(refused: Extract<Reservation, { ok: false }>): HttpError {
  switch (refused.reason) {
    case "in_progress":
      return new HttpError(
        HTTP_TOO_MANY_REQUESTS,
        "question_in_progress",
        "Wait for the answer to your last question",
        refused.retryAfterSeconds,
      );
    case "unavailable":
      return new HttpError(
        HTTP_SERVICE_UNAVAILABLE,
        "ai_budget_unavailable",
        "Questions are paused: the daily counter cannot be reached",
        refused.retryAfterSeconds,
      );
    default:
      return new HttpError(
        HTTP_TOO_MANY_REQUESTS,
        "ai_daily_limit",
        "The questions allowed today are used up",
        refused.retryAfterSeconds,
      );
  }
}
