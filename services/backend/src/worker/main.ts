import { createPool } from "../db/pool.ts";
import { createStripeProvider } from "../payments/stripe.ts";
import { describeError } from "../shared/log-error.ts";
import { runService } from "../shared/run.ts";
import { loadWorkerConfig, type WorkerConfig } from "./config.ts";
import { createLogSender } from "./emails.ts";
import { metadataAccessToken } from "./metadata-token.ts";
import { createPubSubPublisher, PUBSUB_CLOUD_URL } from "./pubsub.ts";
import { buildWorkerServer } from "./server.ts";
import { googleIdentityAuth, sharedTokenAuth, type TaskAuthenticator } from "./task-auth.ts";

const PUBLISH_TIMEOUT_MS = 5000;
const METADATA_TIMEOUT_MS = 2000;

function taskAuthenticator(config: WorkerConfig): TaskAuthenticator {
  if (config.TASK_OIDC_AUDIENCE !== undefined && config.TASK_OIDC_EMAIL !== undefined) {
    return googleIdentityAuth({
      audience: config.TASK_OIDC_AUDIENCE,
      email: config.TASK_OIDC_EMAIL,
    });
  }
  if (config.WORKER_TASK_TOKEN !== undefined) {
    return sharedTokenAuth(config.WORKER_TASK_TOKEN);
  }
  // The config refuses this; kept so a gap fails closed.
  return async () => false;
}

function publisherFor(config: WorkerConfig) {
  const common = {
    projectId: config.PUBSUB_PROJECT_ID,
    topic: config.PUBSUB_TOPIC,
    timeoutMs: PUBLISH_TIMEOUT_MS,
  };
  if (config.PUBSUB_EMULATOR_HOST !== undefined) {
    return createPubSubPublisher({ ...common, baseUrl: `http://${config.PUBSUB_EMULATOR_HOST}` });
  }
  return createPubSubPublisher({
    ...common,
    baseUrl: PUBSUB_CLOUD_URL,
    accessToken: metadataAccessToken({ timeoutMs: METADATA_TIMEOUT_MS }),
  });
}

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
    publisher: publisherFor(config),
    authenticateTask: taskAuthenticator(config),
    inbox: {
      limit: config.WORKER_BATCH_SIZE,
      maxAttempts: config.INBOX_MAX_ATTEMPTS,
      retryBaseSeconds: config.RETRY_BASE_SECONDS,
    },
    outbox: { limit: config.WORKER_BATCH_SIZE, retryBaseSeconds: config.RETRY_BASE_SECONDS },
    deliveries: {
      limit: config.WEBHOOK_BATCH_SIZE,
      maxAttempts: config.WEBHOOK_MAX_ATTEMPTS,
      retryBaseSeconds: config.WEBHOOK_RETRY_BASE_SECONDS,
      runBudgetMs: config.WEBHOOK_RUN_BUDGET_MS,
      concurrency: config.WEBHOOK_CONCURRENCY,
      signingKey: config.WEBHOOK_SIGNING_KEY,
      // Plain http, and the machine itself, only on a development machine.
      sender: {
        timeoutMs: config.WEBHOOK_DELIVERY_TIMEOUT_MS,
        allowInsecureLocal: config.RUNTIME === "local",
      },
    },
    emails: {
      limit: config.EMAIL_BATCH_SIZE,
      maxAttempts: config.EMAIL_MAX_ATTEMPTS,
      retryBaseSeconds: config.EMAIL_RETRY_BASE_SECONDS,
      runBudgetMs: config.EMAIL_RUN_BUDGET_MS,
      sendTimeoutMs: config.EMAIL_SEND_TIMEOUT_MS,
      // No mail provider is configured (ADR 0042): the e-mails are written to the log.
      sender: createLogSender(),
    },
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
