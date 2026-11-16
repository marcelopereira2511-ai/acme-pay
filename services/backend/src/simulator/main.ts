import { loadConfig } from "../shared/config.ts";
import { runService } from "../shared/run.ts";
import { buildSimulatorServer } from "./server.ts";

await runService(loadConfig, buildSimulatorServer);
