import { runService } from "../shared/run.ts";
import { buildApiServer } from "./server.ts";

await runService(buildApiServer);
