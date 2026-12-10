import type { Redis } from "ioredis";
import { GenericContainer, type StartedTestContainer } from "testcontainers";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  type AiLimits,
  type Reservation,
  redisAiBudget,
  secondsUntilNextUtcDay,
} from "../../src/api/ai-budget.ts";
import { createRateLimitRedis } from "../../src/shared/rate-limit.ts";
import { unreachableRedis } from "../helpers/deps.ts";

// The counters live in Redis and not in each process for the same reason as the rate limits: with
// more than one instance behind the load balancer, a person's day is one budget. This runs the
// rules of test/ai-budget.test.ts on a real Redis, where the part that can go wrong is the
// atomicity of "check both counters, then count both".

const REDIS_PORT = 6379;
const LIMITS: AiLimits = { perUserPerDay: 3, perMerchantPerDay: 5, inFlightSeconds: 60 };
const NOON = new Date("2026-12-10T12:00:00Z");

let container: StartedTestContainer;
let url: string;
const clients: Redis[] = [];

async function client(): Promise<Redis> {
  const created = createRateLimitRedis(url, () => {});
  clients.push(created);
  if (created.status !== "ready") {
    await new Promise<void>((resolve) => created.once("ready", () => resolve()));
  }
  return created;
}

async function budget(now: () => Date = () => NOON) {
  return redisAiBudget(await client(), LIMITS, now);
}

// Every test sets its own suffix and so has its own merchant and people: no test sees the counters
// another left in the same Redis.
let randomSuffix = "";

function person(n: number, merchant = "m1") {
  return { userId: `user-${n}-${randomSuffix}`, merchantId: `${merchant}-${randomSuffix}` };
}

async function granted(reservation: Promise<Reservation>) {
  const result = await reservation;
  if (!result.ok) {
    throw new Error(`refused: ${result.reason}`);
  }
  return result;
}

beforeAll(async () => {
  container = await new GenericContainer("redis:7-alpine").withExposedPorts(REDIS_PORT).start();
  url = `redis://${container.getHost()}:${container.getMappedPort(REDIS_PORT)}`;
});

afterAll(async () => {
  for (const created of clients) {
    created.disconnect();
  }
  await container.stop();
});

describe("on a real Redis", () => {
  test("lets a person ask up to the daily limit and then refuses until the next UTC day", async () => {
    randomSuffix = crypto.randomUUID();
    const alice = person(1);
    const instance = await budget();
    for (const _ of [1, 2, 3]) {
      await (await granted(instance.reserve(alice))).release();
    }

    const refused = await instance.reserve(alice);

    expect(refused).toEqual({
      ok: false,
      reason: "user_daily",
      retryAfterSeconds: secondsUntilNextUtcDay(NOON),
    });
  });

  test("shares the merchant's limit among its people", async () => {
    randomSuffix = crypto.randomUUID();
    const instance = await budget();
    for (const who of [person(1), person(1), person(1), person(2), person(2)]) {
      await (await granted(instance.reserve(who))).release();
    }

    expect(await instance.reserve(person(2))).toMatchObject({
      ok: false,
      reason: "merchant_daily",
    });
  });

  test("counts nothing for a refusal", async () => {
    randomSuffix = crypto.randomUUID();
    const instance = await budget();
    for (const _ of [1, 2, 3]) {
      await (await granted(instance.reserve(person(1)))).release();
    }
    for (const _ of [1, 2, 3, 4]) {
      expect((await instance.reserve(person(1))).ok).toBe(false);
    }

    // Two of the merchant's five are left: the four refusals above took none.
    await (await granted(instance.reserve(person(2)))).release();
    await (await granted(instance.reserve(person(2)))).release();
    expect((await instance.reserve(person(2))).ok).toBe(false);
  });

  test("never lets more through than the merchant's limit when many ask at once", async () => {
    randomSuffix = crypto.randomUUID();
    const instance = await budget();
    // Twenty different people, one question each, all at the same moment.
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, n) => instance.reserve(person(100 + n))),
    );

    const letThrough = results.filter((result) => result.ok).length;
    const merchantRefusals = results.filter(
      (result) => !result.ok && result.reason === "merchant_daily",
    ).length;
    expect(letThrough).toBe(LIMITS.perMerchantPerDay);
    expect(merchantRefusals).toBe(20 - LIMITS.perMerchantPerDay);
  });

  test("lets only one question of a person run at once, across instances", async () => {
    randomSuffix = crypto.randomUUID();
    const first = await budget();
    const second = await budget();
    const alice = person(1);
    const running = await granted(first.reserve(alice));

    expect(await second.reserve(alice)).toMatchObject({ ok: false, reason: "in_progress" });
    await running.release();
    expect((await second.reserve(alice)).ok).toBe(true);
  });

  test("lets only one of many parallel questions of a person through", async () => {
    randomSuffix = crypto.randomUUID();
    const instance = await budget();
    const alice = person(1);

    const results = await Promise.all(Array.from({ length: 10 }, () => instance.reserve(alice)));

    expect(results.filter((result) => result.ok)).toHaveLength(1);
  });

  test("a release that arrives late does not free the lock of a newer question", async () => {
    randomSuffix = crypto.randomUUID();
    const redis = await client();
    const instance = redisAiBudget(redis, LIMITS, () => NOON);
    const alice = person(1);
    const stale = await granted(instance.reserve(alice));
    // The first question outlived its lock (a crashed process, a very slow model).
    await redis.del(`acme-pay:ai:busy:${alice.userId}`);
    const current = await granted(instance.reserve(alice));

    await stale.release();

    expect(await instance.reserve(alice)).toMatchObject({ ok: false, reason: "in_progress" });
    await current.release();
  });

  test("keeps every key for a bounded time, so counters and locks cannot pile up", async () => {
    randomSuffix = crypto.randomUUID();
    const redis = await client();
    const instance = redisAiBudget(redis, LIMITS, () => NOON);
    const alice = person(1);
    await granted(instance.reserve(alice));

    const keys = await redis.keys(`acme-pay:ai:*${alice.userId}*`);
    const merchantKeys = await redis.keys(`acme-pay:ai:*${alice.merchantId}*`);

    expect(keys.length).toBeGreaterThanOrEqual(2);
    for (const key of [...keys, ...merchantKeys]) {
      const ttl = await redis.ttl(key);
      expect(ttl, key).toBeGreaterThan(0);
      // A day's counter lives to the end of that UTC day plus an hour; the lock to its own limit.
      expect(ttl, key).toBeLessThanOrEqual(secondsUntilNextUtcDay(NOON) + 3600);
    }
  });

  test("counts a new day separately", async () => {
    randomSuffix = crypto.randomUUID();
    const clock = { now: NOON };
    const instance = await budget(() => clock.now);
    for (const _ of [1, 2, 3]) {
      await (await granted(instance.reserve(person(1)))).release();
    }
    expect((await instance.reserve(person(1))).ok).toBe(false);

    clock.now = new Date("2026-12-11T00:00:05Z");

    expect((await instance.reserve(person(1))).ok).toBe(true);
  });
});

describe("when Redis cannot be reached", () => {
  test("refuses the question at once instead of letting it through uncounted", async () => {
    const unreachable = redisAiBudget(unreachableRedis(), LIMITS, () => NOON);

    const started = Date.now();
    const refused = await unreachable.reserve(person(1));

    expect(refused).toMatchObject({ ok: false, reason: "unavailable" });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  test("a reply lost after Redis counted the question refuses it, and the lock lets go by itself", async () => {
    randomSuffix = crypto.randomUUID();
    const real = await client();
    const alice = person(1);
    // Redis runs the script, and then the answer never arrives.
    const losing = {
      eval: async (...args: Parameters<Redis["eval"]>) => {
        await real.eval(...args);
        throw new Error("command timed out");
      },
    } as unknown as Redis;

    const lost = await redisAiBudget(losing, LIMITS, () => NOON).reserve(alice);
    const next = await redisAiBudget(real, LIMITS, () => NOON).reserve(alice);

    expect(lost).toMatchObject({ ok: false, reason: "unavailable" });
    // Safe, and it costs the person a question and at most the lock's own time.
    expect(next).toMatchObject({ ok: false, reason: "in_progress" });
    const ttl = await real.ttl(`acme-pay:ai:busy:${alice.userId}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(LIMITS.inFlightSeconds);
  });

  test("a release that cannot reach Redis does not throw into the request", async () => {
    randomSuffix = crypto.randomUUID();
    const redis = await client();
    const instance = redisAiBudget(redis, LIMITS, () => NOON);
    const running = await granted(instance.reserve(person(1)));
    redis.disconnect();

    await expect(running.release()).resolves.toBeUndefined();
  });
});
