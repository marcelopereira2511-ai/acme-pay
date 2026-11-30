import { z } from "zod";
import { baseEnvSchema, loadEnv } from "../shared/config.ts";
import {
  databaseEnv,
  minSafeRefundReconcileSeconds,
  providerEnv,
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
    /**
     * Shared secret every task request must carry. The worker's routes change
     * payments, so they are never open. On Cloud Run this is replaced by the
     * identity token the scheduler signs (phase 6).
     */
    WORKER_TASK_TOKEN: z.string().min(MIN_TOKEN_LENGTH),
    /**
     * Address of the Pub/Sub emulator. Publishing to Google Cloud itself needs
     * credentials and arrives with the cloud deployment; until then the worker
     * only starts against the emulator.
     */
    PUBSUB_EMULATOR_HOST: z.string().regex(EMULATOR_HOST),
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
    RECONCILE_PAYMENT_STALE_SECONDS: seconds(1, DEFAULT_PAYMENT_STALE_SECONDS),
    RECONCILE_ORPHAN_AFTER_SECONDS: seconds(MIN_ORPHAN_AFTER_SECONDS, DEFAULT_ORPHAN_AFTER_SECONDS),
    RECONCILE_REFUND_AFTER_SECONDS: seconds(MIN_REFUND_AFTER_SECONDS, DEFAULT_REFUND_AFTER_SECONDS),
  })
  .superRefine((env, ctx) => {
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
