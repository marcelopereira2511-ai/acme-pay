import { runService } from "../shared/run.ts";
import { buildWorkerServer } from "./server.ts";

await runService(buildWorkerServer);
