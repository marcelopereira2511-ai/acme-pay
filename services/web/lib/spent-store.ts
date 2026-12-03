import "server-only";

import type { Store } from "altcha-lib/frameworks/types";

const KEY_PREFIX = "altcha:spent:";

/** The one Redis command the store needs, so tests can stand in for Redis. */
export interface SetIfAbsentClient {
  set(key: string, value: string, mode: "PX", ttlMs: number, condition: "NX"): Promise<unknown>;
}

/**
 * Remembers solved challenges in Redis, shared by every instance of the
 * dashboard: a challenge solved once cannot then be used once on each instance
 * (ADR 0021). `SET … NX PX` marks a challenge spent in one atomic step, and the
 * mark lasts as long as a challenge could still be accepted, then goes by itself.
 *
 * If Redis cannot be reached the command fails, the check fails, and sign-in is
 * refused: replay protection does not quietly turn itself off.
 */
export function redisSpentStore(client: SetIfAbsentClient, ttlMs: number): Store {
  async function setIfAbsent(key: string): Promise<boolean> {
    const answer = await client.set(`${KEY_PREFIX}${key}`, "1", "PX", ttlMs, "NX");
    return answer === "OK";
  }
  return {
    setIfAbsent,
    // Only reached if setIfAbsent were missing; kept for the interface.
    get: async () => false,
    set: async (key: string) => setIfAbsent(key),
  };
}
