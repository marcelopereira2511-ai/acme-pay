import { z } from "zod";
import { loadEnv } from "../shared/config.ts";

// Local development only. Stands in for Cloud Scheduler: calls the worker's
// task routes on a timer. It holds no logic of its own; if it stops, nothing
// is lost, the work just waits for the next call.

const MIN_TOKEN_LENGTH = 24;
const MS_PER_SECOND = 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_INTERVAL_SECONDS = 3600;
const MAX_RETENTION_INTERVAL_SECONDS = 86_400;

const schedulerEnvSchema = z.object({
  WORKER_URL: z.url(),
  WORKER_TASK_TOKEN: z.string().min(MIN_TOKEN_LENGTH),
  QUEUE_INTERVAL_SECONDS: z.coerce.number().int().min(1).max(MAX_INTERVAL_SECONDS).default(2),
  // Deliveries wait on other people's servers, so they have a loop of their own: a slow receiver
  // must not delay the inbox and the outbox.
  DELIVERY_INTERVAL_SECONDS: z.coerce.number().int().min(1).max(MAX_INTERVAL_SECONDS).default(5),
  RECONCILE_INTERVAL_SECONDS: z.coerce.number().int().min(1).max(MAX_INTERVAL_SECONDS).default(60),
  // Retention is housekeeping: hourly is plenty, and a day is the longest worth asking for.
  RETENTION_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .max(MAX_RETENTION_INTERVAL_SECONDS)
    .default(3600),
});

function log(level: "info" | "error", message: string, detail: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ level, service: "scheduler", message, ...detail })}\n`);
}

const env = loadEnv(schedulerEnvSchema);
const workerUrl = env.WORKER_URL.replace(/\/+$/, "");

async function trigger(task: string): Promise<void> {
  try {
    const response = await fetch(`${workerUrl}/tasks/${task}`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.WORKER_TASK_TOKEN}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    // The body is not used; release the socket instead of holding it until GC.
    await response.body?.cancel();
    if (!response.ok) {
      log("error", "task refused", { task, status: response.status });
    }
  } catch (error) {
    log("error", "task not reached", {
      task,
      reason: error instanceof Error ? error.message : "unknown",
    });
  }
}

/** Runs a task, waits, runs it again: a slow run is never overlapped by the next. */
function every(intervalSeconds: number, tasks: readonly string[]): void {
  const run = async (): Promise<void> => {
    for (const task of tasks) {
      await trigger(task);
    }
    setTimeout(run, intervalSeconds * MS_PER_SECOND);
  };
  void run();
}

every(env.QUEUE_INTERVAL_SECONDS, ["inbox", "outbox", "emails"]);
every(env.DELIVERY_INTERVAL_SECONDS, ["deliveries"]);
every(env.RECONCILE_INTERVAL_SECONDS, ["reconcile"]);
every(env.RETENTION_INTERVAL_SECONDS, ["retention"]);
log("info", "scheduler started", {
  queue_interval_seconds: env.QUEUE_INTERVAL_SECONDS,
  delivery_interval_seconds: env.DELIVERY_INTERVAL_SECONDS,
  reconcile_interval_seconds: env.RECONCILE_INTERVAL_SECONDS,
  retention_interval_seconds: env.RETENTION_INTERVAL_SECONDS,
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => process.exit(0));
}
