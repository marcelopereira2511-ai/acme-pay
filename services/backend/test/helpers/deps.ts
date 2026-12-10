import type { Redis } from "ioredis";
import type pg from "pg";
import type { ApiDependencies } from "../../src/api/dependencies.ts";
import type { PaymentProvider } from "../../src/payments/provider.ts";
import { type Config, loadConfig } from "../../src/shared/config.ts";
import { createRateLimitRedis } from "../../src/shared/rate-limit.ts";
import type { WebhooksDependencies } from "../../src/webhooks/server.ts";
import { testVerifier } from "./tokens.ts";

// Dependencies for tests that never reach the database or the provider: the
// pool only has to be closable and the provider only has to exist.

export const notUsed = (): Promise<never> => Promise.reject(new Error("not used in these tests"));

export const closablePool = { end: async () => {} } as unknown as pg.Pool;

export const unusedProvider: PaymentProvider = {
  createPayment: notUsed,
  getPayment: notUsed,
  createRefund: notUsed,
  getRefund: notUsed,
  findRefund: notUsed,
  getDispute: notUsed,
};

export function testConfig(env: Record<string, string> = {}): Config {
  return loadConfig({ NODE_ENV: "test", ...env });
}

export function testApiDeps(overrides: Partial<ApiDependencies> = {}): ApiDependencies {
  return {
    pool: closablePool,
    verifyToken: testVerifier,
    now: () => new Date(),
    stepUpMaxAgeSeconds: 300,
    provider: unusedProvider,
    publicWebUrl: "https://dashboard.example.com",
    webhooks: { signingKey: "unit-test-webhook-signing-key-0123456789", allowInsecureLocal: false },
    ...overrides,
  };
}

export function testWebhooksDeps(
  overrides: Partial<WebhooksDependencies> = {},
): WebhooksDependencies {
  return {
    pool: closablePool,
    webhookSecret: "whsec_unit_test_secret",
    toleranceSeconds: 300,
    now: () => new Date(),
    ...overrides,
  };
}

/**
 * A client for counters that are not there, built the way production builds
 * its own, so the outage tests run the real client options.
 */
export function unreachableRedis(): Redis {
  return createRateLimitRedis("redis://127.0.0.1:1", () => {});
}
