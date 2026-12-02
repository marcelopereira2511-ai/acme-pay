import { describeError } from "../shared/log-error.ts";
import { describeStoreError } from "../shared/rate-limit.ts";
import { runService } from "../shared/run.ts";
import { loadApiConfig } from "./config.ts";
import { createApiDependencies } from "./dependencies.ts";
import { buildApiServer } from "./server.ts";

await runService(loadApiConfig, (config) => {
  // The pool and the rate-limit store report background failures through the
  // server's logger, which only exists once the server is built.
  let reportIdleError: (error: Error) => void = () => {};
  let reportStoreError: (error: Error) => void = () => {};
  const deps = createApiDependencies(
    config,
    (error) => reportIdleError(error),
    (error) => reportStoreError(error),
  );
  const app = buildApiServer(config, deps);
  reportIdleError = (error) =>
    app.log.error({ error: describeError(error) }, "idle database connection failed");
  // Never the error object: ioredis attaches the failed command, which for a
  // rejected login holds the Redis password.
  reportStoreError = (error) =>
    app.log.warn(describeStoreError(error), "rate limit store connection failed");
  return app;
});
