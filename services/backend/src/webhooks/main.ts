import { loadConfig } from "../shared/config.ts";
import { runService } from "../shared/run.ts";
import { buildWebhooksServer } from "./server.ts";

await runService(loadConfig, buildWebhooksServer);
