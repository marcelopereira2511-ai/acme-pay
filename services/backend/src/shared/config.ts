import { z } from "zod";

const MIN_PORT = 1;
const MAX_PORT = 65_535;
const DEFAULT_PORT = 8080;
const MAX_PROXY_HOPS = 5;

export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(MIN_PORT).max(MAX_PORT).default(DEFAULT_PORT),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  /**
   * How many reverse proxies sit in front of the service. The caller's address
   * is read from X-Forwarded-For only for that many hops, so a client cannot
   * choose its own address to dodge a limit. 0 means none: use the socket.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(MAX_PROXY_HOPS).default(0),
  /**
   * Where the service runs. `cloud` turns on the checks that only make sense
   * there (TLS to Redis, https keys address, Google identity for tasks), and
   * is set by the Terraform. Not NODE_ENV: Compose runs production builds. On
   * Cloud Run it is `cloud` whatever is set (see withRuntime).
   */
  RUNTIME: z.enum(["local", "cloud"]).default("local"),
});

export type Config = Readonly<z.infer<typeof baseEnvSchema>>;

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

/**
 * Cloud Run sets `K_SERVICE` in every service. There the cloud checks are on
 * even if `RUNTIME` was dropped from the deployment, and a `RUNTIME=local`
 * that would turn them off is refused: a lost setting must not fail open.
 */
function withRuntime(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const onCloudRun = env.K_SERVICE !== undefined && env.K_SERVICE !== "";
  if (!onCloudRun) {
    return env;
  }
  if (env.RUNTIME !== undefined && env.RUNTIME !== "cloud") {
    throw new ConfigError("Invalid environment variables: RUNTIME (Cloud Run is the cloud)");
  }
  return { ...env, RUNTIME: "cloud" };
}

/**
 * Parses the process environment once, at startup. The error names the
 * variables that failed but never echoes their values, which may be secrets.
 */
export function loadEnv<Schema extends z.ZodType>(
  schema: Schema,
  env: NodeJS.ProcessEnv = process.env,
): Readonly<z.infer<Schema>> {
  const result = schema.safeParse(withRuntime(env));
  if (!result.success) {
    const invalidNames = [...new Set(result.error.issues.map((issue) => issue.path.join(".")))];
    throw new ConfigError(`Invalid environment variables: ${invalidNames.join(", ")}`);
  }
  return Object.freeze(result.data);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return loadEnv(baseEnvSchema, env);
}
