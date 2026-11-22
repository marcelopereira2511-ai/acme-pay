import { runService } from "../shared/run.ts";
import { loadSimulatorConfig } from "./config.ts";
import { buildSimulatorServer } from "./server.ts";

await runService(loadSimulatorConfig, (config) =>
  buildSimulatorServer(config, {
    webhook:
      config.WEBHOOK_URL === undefined || config.WEBHOOK_SECRET === undefined
        ? undefined
        : { url: config.WEBHOOK_URL, secret: config.WEBHOOK_SECRET },
  }),
);
