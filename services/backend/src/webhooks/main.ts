import { createPool } from "../db/pool.ts";
import { describeError } from "../shared/log-error.ts";
import { createRateLimitRedis, describeStoreError } from "../shared/rate-limit.ts";
import { runService } from "../shared/run.ts";
import { loadWebhooksConfig } from "./config.ts";
import { buildWebhooksServer } from "./server.ts";

await runService(loadWebhooksConfig, (config) => {
  // The pool and the rate-limit store report background failures through the
  // server's logger, which only exists once the server is built.
  let reportIdleError: (error: Error) => void = () => {};
  let reportStoreError: (error: Error) => void = () => {};
  const app = buildWebhooksServer(config, {
    rateLimitRedis: createRateLimitRedis(config.REDIS_URL, (error) => reportStoreError(error)),
    pool: createPool({
      databaseUrl: config.DATABASE_URL,
      maxConnections: config.DATABASE_POOL_MAX,
      applicationName: "acme-pay-webhooks",
      onIdleError: (error) => reportIdleError(error),
    }),
    webhookSecret: config.STRIPE_WEBHOOK_SECRET,
    toleranceSeconds: config.WEBHOOK_TOLERANCE_SECONDS,
    now: () => new Date(),
  });
  reportIdleError = (error) =>
    app.log.error({ error: describeError(error) }, "idle database connection failed");
  // Never the error object: ioredis attaches the failed command, which for a
  // rejected login holds the Redis password.
  reportStoreError = (error) =>
    app.log.warn(describeStoreError(error), "rate limit store connection failed");
  return app;
});
