import type { Redis } from "ioredis";
import { GenericContainer, type StartedTestContainer } from "testcontainers";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { API_RATE_LIMITS } from "../../src/api/rate-limits.ts";
import { buildApiServer } from "../../src/api/server.ts";
import { createRateLimitRedis } from "../../src/shared/rate-limit.ts";
import { buildWebhooksServer } from "../../src/webhooks/server.ts";
import { testApiDeps, testConfig, testWebhooksDeps } from "../helpers/deps.ts";
import { issueToken } from "../helpers/tokens.ts";

// The reason the counters live in Redis and not in each process: with more
// than one instance behind a load balancer, one budget has to be shared.

const REDIS_PORT = 6379;
const config = testConfig();

let container: StartedTestContainer;
let url: string;
const clients: Redis[] = [];

/** A connected client: before it is ready the API serves uncounted and the receiver refuses. */
async function client(): Promise<Redis> {
  const created = createRateLimitRedis(url, () => {});
  clients.push(created);
  if (created.status !== "ready") {
    await new Promise<void>((resolve) => created.once("ready", () => resolve()));
  }
  return created;
}

async function apiInstance(userPerMinute: number) {
  return buildApiServer(
    config,
    testApiDeps({
      rateLimitRedis: await client(),
      rateLimits: { ...API_RATE_LIMITS, userPerMinute },
    }),
  );
}

async function receiverInstance(ipPerMinute: number) {
  return buildWebhooksServer(
    config,
    testWebhooksDeps({ rateLimitRedis: await client(), rateLimits: { ipPerMinute } }),
  );
}

const postWebhook = (instance: Awaited<ReturnType<typeof receiverInstance>>, address: string) =>
  instance.inject({
    method: "POST",
    url: "/webhooks/stripe",
    headers: { "content-type": "application/json" },
    payload: "{}",
    remoteAddress: address,
  });

beforeAll(async () => {
  container = await new GenericContainer("redis:7-alpine").withExposedPorts(REDIS_PORT).start();
  url = `redis://${container.getHost()}:${container.getMappedPort(REDIS_PORT)}`;
});

afterAll(async () => {
  for (const created of clients) {
    created.disconnect();
  }
  // The last test stops the container on purpose; stopping it again is harmless.
  await container.stop().catch(() => {});
});

describe("rate limits with a real Redis", () => {
  test("two API instances spend one budget per user", async () => {
    const first = await apiInstance(5);
    const second = await apiInstance(5);
    const headers = {
      authorization: `Bearer ${await issueToken({ userId: crypto.randomUUID() })}`,
    };

    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const instance = i % 2 === 0 ? first : second;
      const response = await instance.inject({ method: "GET", url: "/v1/merchant", headers });
      statuses.push(response.statusCode);
    }
    await first.close();
    await second.close();

    // Each instance served only three requests; the sixth overall is refused.
    expect(statuses.slice(0, 5)).not.toContain(429);
    expect(statuses[5]).toBe(429);
  });

  test("two webhook receivers spend one budget per address", async () => {
    const first = await receiverInstance(3);
    const second = await receiverInstance(3);

    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const instance = i % 2 === 0 ? first : second;
      statuses.push((await postWebhook(instance, "10.1.0.1")).statusCode);
    }
    await first.close();
    await second.close();

    expect(statuses).toEqual([400, 400, 400, 429]);
  });

  // Keep this last: it stops the shared Redis.
  test("the receiver refuses while Redis is gone, and the API keeps serving", async () => {
    const api = await apiInstance(100);
    const receiver = await receiverInstance(100);
    const headers = {
      authorization: `Bearer ${await issueToken({ userId: crypto.randomUUID() })}`,
    };
    const before = await postWebhook(receiver, "10.1.0.3");

    await container.stop();
    const duringReceiver = await postWebhook(receiver, "10.1.0.3");
    const duringApi = await api.inject({ method: "GET", url: "/v1/merchant", headers });
    await api.close();
    await receiver.close();

    expect(before.statusCode).toBe(400);
    expect(duringReceiver.statusCode).toBe(503);
    expect([429, 503]).not.toContain(duringApi.statusCode);
  });
});
