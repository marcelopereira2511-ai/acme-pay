import type { FastifyInstance } from "fastify";
import type { Config } from "./config.ts";
import { describeError } from "./log-error.ts";

const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT"] as const;

function shutDown(app: FastifyInstance, signal: string): void {
  app.log.info({ signal }, "shutting down");
  app.close().then(
    () => process.exit(0),
    (error: unknown) => {
      app.log.error({ error: describeError(error) }, "shutdown failed");
      process.exit(1);
    },
  );
}

/**
 * Process entrypoint shared by the three services: load config, listen, and
 * drain in-flight requests when Cloud Run (or Docker) sends SIGTERM.
 */
export async function runService<ServiceConfig extends Config>(
  load: () => ServiceConfig,
  build: (config: ServiceConfig) => FastifyInstance,
): Promise<void> {
  try {
    const config = load();
    const app = build(config);
    await app.listen({ host: config.HOST, port: config.PORT });
    for (const signal of SHUTDOWN_SIGNALS) {
      process.once(signal, () => shutDown(app, signal));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
