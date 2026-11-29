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
});

export type Config = Readonly<z.infer<typeof baseEnvSchema>>;

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

/**
 * Parses the process environment once, at startup. The error names the
 * variables that failed but never echoes their values, which may be secrets.
 */
export function loadEnv<Schema extends z.ZodType>(
  schema: Schema,
  env: NodeJS.ProcessEnv = process.env,
): Readonly<z.infer<Schema>> {
  const result = schema.safeParse(env);
  if (!result.success) {
    const invalidNames = [...new Set(result.error.issues.map((issue) => issue.path.join(".")))];
    throw new ConfigError(`Invalid environment variables: ${invalidNames.join(", ")}`);
  }
  return Object.freeze(result.data);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return loadEnv(baseEnvSchema, env);
}
