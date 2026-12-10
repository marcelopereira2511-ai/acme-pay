import { z } from "zod";
import { baseEnvSchema, loadEnv } from "../shared/config.ts";
import {
  databaseEnv,
  minSafeRefundReconcileSeconds,
  providerEnv,
  requireStripeInCloud,
  requireWebhookSigningKeyInCloud,
  webhookSigningEnv,
} from "../shared/service-config.ts";

const MIN_TOKEN_LENGTH = 24;
const MAX_BATCH = 500;
const DEFAULT_BATCH = 100;
// Retention deletes rows nobody reads, so a run may take more at a time.
// Kept under what one DELETE can do inside the pool's statement timeout.
const MAX_RETENTION_BATCH = 5000;
const DEFAULT_RETENTION_BATCH = 1000;
const DEFAULT_MAX_ATTEMPTS = 8;
const MAX_MAX_ATTEMPTS = 20;
const DEFAULT_RETRY_BASE_SECONDS = 30;
const DEFAULT_WEBHOOK_RETRY_BASE_SECONDS = 60;
const MIN_DELIVERY_TIMEOUT_MS = 500;
const MAX_DELIVERY_TIMEOUT_MS = 30_000;
const DEFAULT_DELIVERY_TIMEOUT_MS = 10_000;
// A run of deliveries is serial and each send may wait on a merchant's server, so it is smaller
// than a run of the inbox, and it stops starting sends before the scheduler gives up on the call.
const MAX_DELIVERY_BATCH = 500;
const DEFAULT_DELIVERY_BATCH = 100;
const MIN_DELIVERY_RUN_BUDGET_MS = 1000;
const MAX_DELIVERY_RUN_BUDGET_MS = 120_000;
const DEFAULT_DELIVERY_RUN_BUDGET_MS = 15_000;
const MAX_DELIVERY_CONCURRENCY = 20;
const DEFAULT_DELIVERY_CONCURRENCY = 3;
// A run lasts at most its budget plus one send's timeout, and the cloud's scheduler gives up on a
// call after 60 s (the laptop's after 30 s: the defaults fit under that too).
const MAX_DELIVERY_RUN_MS = 55_000;
const MAX_EMAIL_BATCH = 500;
const DEFAULT_EMAIL_BATCH = 50;
const MAX_EMAIL_RUN_BUDGET_MS = 55_000;
const DEFAULT_EMAIL_RUN_BUDGET_MS = 15_000;
const DEFAULT_EMAIL_MAX_ATTEMPTS = 5;
const DEFAULT_EMAIL_SEND_TIMEOUT_MS = 10_000;
const DEFAULT_PAYMENT_STALE_SECONDS = 120;
// The provider keeps a checkout page open for 30 minutes; ten more for margin.
const MIN_ORPHAN_AFTER_SECONDS = 1800;
const DEFAULT_ORPHAN_AFTER_SECONDS = 2400;
// A coarse floor; the real bound depends on the provider timeout and is
// checked below, once that value is known (minSafeRefundReconcileSeconds).
const MIN_REFUND_AFTER_SECONDS = 240;
const DEFAULT_REFUND_AFTER_SECONDS = 300;
const ONE_DAY_SECONDS = 86_400;
// The emulator is reached over plain http on the machine or the Compose network.
const EMULATOR_HOST = /^(localhost|127\.0\.0\.1|pubsub):\d{2,5}$/;

const seconds = (minimum: number, fallback: number) =>
  z.coerce.number().int().min(minimum).max(ONE_DAY_SECONDS).default(fallback);

const workerEnvSchema = baseEnvSchema
  .extend({
    ...databaseEnv,
    ...providerEnv,
    ...webhookSigningEnv,
    /**
     * Shared secret every task request must carry, on the laptop. The worker's
     * routes change payments, so they are never open. In the cloud the
     * scheduler's identity token is checked instead (the two below).
     */
    WORKER_TASK_TOKEN: z.string().min(MIN_TOKEN_LENGTH).optional(),
    /** The audience the scheduler's identity token must carry: the worker's address. */
    TASK_OIDC_AUDIENCE: z.url({ protocol: /^https$/ }).optional(),
    /** The only service account whose identity token may run a task. */
    TASK_OIDC_EMAIL: z.email().optional(),
    /**
     * Address of the Pub/Sub emulator. Unset in the cloud, where the worker
     * publishes to Google Cloud with its service account's token.
     */
    PUBSUB_EMULATOR_HOST: z.string().regex(EMULATOR_HOST).optional(),
    PUBSUB_PROJECT_ID: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/),
    PUBSUB_TOPIC: z
      .string()
      .regex(/^[A-Za-z][A-Za-z0-9._~-]{2,254}$/)
      .default("acme-pay-payment-events"),
    WORKER_BATCH_SIZE: z.coerce.number().int().min(1).max(MAX_BATCH).default(DEFAULT_BATCH),
    /** Most rows retention deletes from each table in one run. */
    RETENTION_BATCH_SIZE: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_RETENTION_BATCH)
      .default(DEFAULT_RETENTION_BATCH),
    INBOX_MAX_ATTEMPTS: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_MAX_ATTEMPTS)
      .default(DEFAULT_MAX_ATTEMPTS),
    RETRY_BASE_SECONDS: seconds(1, DEFAULT_RETRY_BASE_SECONDS),
    /** How long one webhook delivery may take, lookup included. */
    WEBHOOK_DELIVERY_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(MIN_DELIVERY_TIMEOUT_MS)
      .max(MAX_DELIVERY_TIMEOUT_MS)
      .default(DEFAULT_DELIVERY_TIMEOUT_MS),
    /** Most deliveries one run sends. */
    WEBHOOK_BATCH_SIZE: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_DELIVERY_BATCH)
      .default(DEFAULT_DELIVERY_BATCH),
    /** How many deliveries one run sends at the same time. */
    WEBHOOK_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_DELIVERY_CONCURRENCY)
      .default(DEFAULT_DELIVERY_CONCURRENCY),
    /** How long one run keeps starting sends. */
    WEBHOOK_RUN_BUDGET_MS: z.coerce
      .number()
      .int()
      .min(MIN_DELIVERY_RUN_BUDGET_MS)
      .max(MAX_DELIVERY_RUN_BUDGET_MS)
      .default(DEFAULT_DELIVERY_RUN_BUDGET_MS),
    WEBHOOK_MAX_ATTEMPTS: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_MAX_ATTEMPTS)
      .default(DEFAULT_MAX_ATTEMPTS),
    WEBHOOK_RETRY_BASE_SECONDS: seconds(1, DEFAULT_WEBHOOK_RETRY_BASE_SECONDS),
    /** Most e-mails one run handles, and how long it keeps starting them (no mail provider yet: ADR 0042). */
    EMAIL_BATCH_SIZE: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_EMAIL_BATCH)
      .default(DEFAULT_EMAIL_BATCH),
    EMAIL_RUN_BUDGET_MS: z.coerce
      .number()
      .int()
      .min(MIN_DELIVERY_RUN_BUDGET_MS)
      .max(MAX_EMAIL_RUN_BUDGET_MS)
      .default(DEFAULT_EMAIL_RUN_BUDGET_MS),
    /** How long one e-mail may take to send; a sender that does not answer is a failed attempt. */
    EMAIL_SEND_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(MIN_DELIVERY_TIMEOUT_MS)
      .max(MAX_DELIVERY_TIMEOUT_MS)
      .default(DEFAULT_EMAIL_SEND_TIMEOUT_MS),
    EMAIL_MAX_ATTEMPTS: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_MAX_ATTEMPTS)
      .default(DEFAULT_EMAIL_MAX_ATTEMPTS),
    EMAIL_RETRY_BASE_SECONDS: seconds(1, DEFAULT_RETRY_BASE_SECONDS),
    RECONCILE_PAYMENT_STALE_SECONDS: seconds(1, DEFAULT_PAYMENT_STALE_SECONDS),
    RECONCILE_ORPHAN_AFTER_SECONDS: seconds(MIN_ORPHAN_AFTER_SECONDS, DEFAULT_ORPHAN_AFTER_SECONDS),
    RECONCILE_REFUND_AFTER_SECONDS: seconds(MIN_REFUND_AFTER_SECONDS, DEFAULT_REFUND_AFTER_SECONDS),
  })
  .superRefine((env, ctx) => {
    const usesGoogleIdentity =
      env.TASK_OIDC_AUDIENCE !== undefined || env.TASK_OIDC_EMAIL !== undefined;
    const isOneMissing = env.TASK_OIDC_AUDIENCE === undefined || env.TASK_OIDC_EMAIL === undefined;
    if (usesGoogleIdentity && isOneMissing) {
      ctx.addIssue({
        code: "custom",
        path: [env.TASK_OIDC_AUDIENCE === undefined ? "TASK_OIDC_AUDIENCE" : "TASK_OIDC_EMAIL"],
        message: "the scheduler's audience and account go together",
      });
    }
    if (usesGoogleIdentity === (env.WORKER_TASK_TOKEN !== undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["WORKER_TASK_TOKEN"],
        message: "set either a task token or the scheduler's identity, exactly one",
      });
    }
    if (env.WEBHOOK_RUN_BUDGET_MS + env.WEBHOOK_DELIVERY_TIMEOUT_MS > MAX_DELIVERY_RUN_MS) {
      ctx.addIssue({
        code: "custom",
        path: ["WEBHOOK_RUN_BUDGET_MS"],
        message: `the run's budget and a delivery's timeout together must be at most ${MAX_DELIVERY_RUN_MS} ms, or the scheduler gives up on the call`,
      });
    }
    if (env.EMAIL_RUN_BUDGET_MS + env.EMAIL_SEND_TIMEOUT_MS > MAX_DELIVERY_RUN_MS) {
      ctx.addIssue({
        code: "custom",
        path: ["EMAIL_RUN_BUDGET_MS"],
        message: `the run's budget and an e-mail's timeout together must be at most ${MAX_DELIVERY_RUN_MS} ms, or the scheduler gives up on the call`,
      });
    }
    if (env.WEBHOOK_CONCURRENCY > env.DATABASE_POOL_MAX) {
      ctx.addIssue({
        code: "custom",
        path: ["WEBHOOK_CONCURRENCY"],
        message:
          "a send holds a connection of the pool: there cannot be more at once than connections",
      });
    }
    requireStripeInCloud(env, ctx);
    requireWebhookSigningKeyInCloud(env, ctx);
    if (env.RUNTIME === "cloud") {
      // The cloud has neither a local scheduler nor an emulator.
      if (env.WORKER_TASK_TOKEN !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["WORKER_TASK_TOKEN"],
          message: "in the cloud, tasks are authorised by the scheduler's identity",
        });
      }
      if (env.PUBSUB_EMULATOR_HOST !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["PUBSUB_EMULATOR_HOST"],
          message: "the cloud publishes to Google Cloud, not to an emulator",
        });
      }
    } else if (env.PUBSUB_EMULATOR_HOST === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["PUBSUB_EMULATOR_HOST"],
        message: "outside the cloud the worker publishes to the emulator",
      });
    }
    // The window within which reconciliation leaves a `created` refund to the
    // API must cover the API's own worst-case attempt. With a large provider
    // timeout the fixed floor above is not enough, so the config is refused at
    // startup rather than racing in production.
    const minimum = minSafeRefundReconcileSeconds(
      env.PROVIDER_TIMEOUT_MS,
      env.PROVIDER_MAX_RETRIES,
    );
    if (env.RECONCILE_REFUND_AFTER_SECONDS < minimum) {
      ctx.addIssue({
        code: "custom",
        path: ["RECONCILE_REFUND_AFTER_SECONDS"],
        message: `must be at least ${minimum} for a provider timeout of ${env.PROVIDER_TIMEOUT_MS} ms`,
      });
    }
  });

export type WorkerConfig = Readonly<z.infer<typeof workerEnvSchema>>;

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  return loadEnv(workerEnvSchema, env);
}
