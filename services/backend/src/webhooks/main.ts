import { createPool } from "../db/pool.ts";
import { runService } from "../shared/run.ts";
import { loadWebhooksConfig } from "./config.ts";
import { buildWebhooksServer } from "./server.ts";

await runService(loadWebhooksConfig, (config) => {
  // The pool reports idle-connection failures through the server's logger,
  // which only exists once the server is built.
  let reportIdleError: (error: Error) => void = () => {};
  const app = buildWebhooksServer(config, {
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
  reportIdleError = (error) => app.log.error({ err: error }, "idle database connection failed");
  return app;
});
