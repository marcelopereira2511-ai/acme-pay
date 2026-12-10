import type { FastifyInstance } from "fastify";
import type pg from "pg";
import type { PaymentProvider } from "../payments/provider.ts";
import type { Config } from "../shared/config.ts";
import { unauthenticated } from "../shared/errors.ts";
import { buildServer } from "../shared/server.ts";
import { type DeliveryOptions, deliverWebhooks } from "./deliveries.ts";
import { type EmailOptions, sendEmails } from "./emails.ts";
import { type InboxOptions, processInbox } from "./inbox.ts";
import { type EventPublisher, type OutboxOptions, publishOutbox } from "./outbox.ts";
import { type ReconcileOptions, reconcile } from "./reconcile.ts";
import { applyRetention, type RetentionOptions } from "./retention.ts";
import type { TaskAuthenticator } from "./task-auth.ts";

/** Everything the worker talks to. Tests pass their own. */
export interface WorkerDependencies {
  /** Connected as the system role. */
  readonly pool: pg.Pool;
  readonly provider: PaymentProvider;
  readonly publisher: EventPublisher;
  /**
   * Decides whether a task request may run: a shared token locally, Google's
   * identity in the cloud.
   */
  readonly authenticateTask: TaskAuthenticator;
  readonly inbox: InboxOptions;
  readonly outbox: OutboxOptions;
  readonly deliveries: DeliveryOptions;
  readonly emails: EmailOptions;
  readonly reconcile: ReconcileOptions;
  readonly retention: RetentionOptions;
}

/**
 * Processes the inbox, publishes the outbox, reconciles and applies retention. Work is triggered
 * over HTTP (a scheduler calling these routes) because Cloud Run scales to
 * zero and a polling loop would not run. Each route does one bounded batch
 * and reports what it did; calling one twice, or twice at once, is safe.
 */
export function buildWorkerServer(config: Config, deps: WorkerDependencies): FastifyInstance {
  const app = buildServer("worker", config);

  app.addHook("onClose", async () => {
    await deps.pool.end();
  });

  app.register(
    async (tasks) => {
      tasks.addHook("onRequest", async (request) => {
        if (!(await deps.authenticateTask(request.headers.authorization))) {
          throw unauthenticated();
        }
      });

      tasks.post("/inbox", async () => ({
        data: await processInbox(deps.pool, deps.provider, deps.inbox),
      }));

      tasks.post("/outbox", async () => ({
        data: await publishOutbox(deps.pool, deps.publisher, deps.outbox),
      }));

      tasks.post("/deliveries", async (request) => {
        const summary = await deliverWebhooks(deps.pool, deps.deliveries, (detail, message) =>
          request.log.warn(detail, message),
        );
        // Counts only: nothing about a delivery's body or address is logged.
        request.log.info(summary, "delivery run");
        return { data: summary };
      });

      tasks.post("/emails", async (request) => {
        const summary = await sendEmails(deps.pool, deps.emails, (detail, message) =>
          request.log.info(detail, message),
        );
        // Counts only: nothing about an e-mail's person is logged.
        request.log.info(summary, "e-mail run");
        return { data: summary };
      });

      tasks.post("/reconcile", async (request) => ({
        data: await reconcile(deps.pool, deps.provider, deps.reconcile, (detail, message) =>
          request.log.warn(detail, message),
        ),
      }));

      tasks.post("/retention", async (request) => {
        const summary = await applyRetention(deps.pool, deps.retention, (detail, message) =>
          request.log.warn(detail, message),
        );
        // Counts only: nothing about a row is logged.
        request.log.info(summary, "retention run");
        return { data: summary };
      });
    },
    { prefix: "/tasks" },
  );

  return app;
}
