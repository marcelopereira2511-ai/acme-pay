import { runService } from "../shared/run.ts";
import { buildWebhooksServer } from "./server.ts";

await runService(buildWebhooksServer);
