import { runService } from "../shared/run.ts";
import { loadApiConfig } from "./config.ts";
import { createApiDependencies } from "./dependencies.ts";
import { buildApiServer } from "./server.ts";

await runService(loadApiConfig, (config) => {
  // The pool reports idle-connection failures through the server's logger,
  // which only exists once the server is built.
  let reportIdleError: (error: Error) => void = () => {};
  const deps = createApiDependencies(config, (error) => reportIdleError(error));
  const app = buildApiServer(config, deps);
  reportIdleError = (error) => app.log.error({ err: error }, "idle database connection failed");
  return app;
});
