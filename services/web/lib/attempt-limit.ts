/**
 * Counts attempts per key (a user id) over a sliding window, in this process.
 *
 * It is a guard for the dashboard's own server, which calls Supabase from one
 * address for every user: without it, one person hammering the code check
 * would use up the budget every other person shares. It is per instance, so
 * with more than one dashboard instance each has its own count; the cloud
 * deployment moves it to the shared Redis (ADR 0015).
 */
export interface AttemptLimiter {
  /** Seconds to wait before another attempt, or 0 when one is allowed now. */
  waitSeconds(key: string): number;
  /** Counts one attempt for the key. */
  record(key: string): void;
  /** Forgets the key, after a success. */
  reset(key: string): void;
}

interface Options {
  /** Attempts allowed inside the window. */
  readonly max: number;
  readonly windowMs: number;
  readonly now?: () => number;
  /** Keys remembered at once; the oldest is dropped beyond this. */
  readonly maxKeys?: number;
}

const DEFAULT_MAX_KEYS = 10_000;
const MS_PER_SECOND = 1000;

export function createAttemptLimiter({
  max,
  windowMs,
  now = Date.now,
  maxKeys = DEFAULT_MAX_KEYS,
}: Options): AttemptLimiter {
  const attempts = new Map<string, readonly number[]>();

  const recent = (key: string): readonly number[] => {
    const cutoff = now() - windowMs;
    return (attempts.get(key) ?? []).filter((at) => at > cutoff);
  };

  return {
    waitSeconds(key) {
      const inWindow = recent(key);
      const oldest = inWindow[0];
      if (inWindow.length < max || oldest === undefined) {
        return 0;
      }
      return Math.max(1, Math.ceil((oldest + windowMs - now()) / MS_PER_SECOND));
    },
    record(key) {
      attempts.set(key, [...recent(key), now()]);
      if (attempts.size > maxKeys) {
        const oldestKey = attempts.keys().next().value;
        if (oldestKey !== undefined) {
          attempts.delete(oldestKey);
        }
      }
    },
    reset(key) {
      attempts.delete(key);
    },
  };
}
