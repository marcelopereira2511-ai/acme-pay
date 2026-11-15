import { loadConfig } from "../shared/config.ts";
import { runService } from "../shared/run.ts";
import { buildWorkerServer } from "./server.ts";

await runService(loadConfig, buildWorkerServer);
