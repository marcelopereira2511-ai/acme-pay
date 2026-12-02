import { createPool } from "../db/pool.ts";
import { createStripeProvider } from "../payments/stripe.ts";
import { describeError } from "../shared/log-error.ts";
import { runService } from "../shared/run.ts";
import { loadWorkerConfig } from "./config.ts";
import { createPubSubPublisher } from "./pubsub.ts";
import { buildWorkerServer } from "./server.ts";

const PUBLISH_TIMEOUT_MS = 5000;

await runService(loadWorkerConfig, (config) => {
  // The pool reports idle-connection failures through the server's logger,
  // which only exists once the server is built.
  let reportIdleError: (error: Error) => void = () => {};
  const app = buildWorkerServer(config, {
    pool: createPool({
      databaseUrl: config.DATABASE_URL,
      maxConnections: config.DATABASE_POOL_MAX,
      applicationName: "acme-pay-worker",
      onIdleError: (error) => reportIdleError(error),
    }),
    provider: createStripeProvider({
      secretKey: config.STRIPE_SECRET_KEY,
      baseUrl: config.STRIPE_API_BASE_URL,
      timeoutMs: config.PROVIDER_TIMEOUT_MS,
      maxRetries: config.PROVIDER_MAX_RETRIES,
    }),
    publisher: createPubSubPublisher({
      baseUrl: `http://${config.PUBSUB_EMULATOR_HOST}`,
      projectId: config.PUBSUB_PROJECT_ID,
      topic: config.PUBSUB_TOPIC,
      timeoutMs: PUBLISH_TIMEOUT_MS,
    }),
    taskToken: config.WORKER_TASK_TOKEN,
    inbox: {
      limit: config.WORKER_BATCH_SIZE,
      maxAttempts: config.INBOX_MAX_ATTEMPTS,
      retryBaseSeconds: config.RETRY_BASE_SECONDS,
    },
    outbox: { limit: config.WORKER_BATCH_SIZE, retryBaseSeconds: config.RETRY_BASE_SECONDS },
    retention: { limit: config.RETENTION_BATCH_SIZE },
    reconcile: {
      limit: config.WORKER_BATCH_SIZE,
      paymentStaleSeconds: config.RECONCILE_PAYMENT_STALE_SECONDS,
      orphanAfterSeconds: config.RECONCILE_ORPHAN_AFTER_SECONDS,
      refundAfterSeconds: config.RECONCILE_REFUND_AFTER_SECONDS,
    },
  });
  reportIdleError = (error) =>
    app.log.error({ error: describeError(error) }, "idle database connection failed");
  return app;
});
