import { z } from "zod";

const MIN_PORT = 1;
const MAX_PORT = 65_535;
const DEFAULT_PORT = 8080;

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(MIN_PORT).max(MAX_PORT).default(DEFAULT_PORT),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
});

export type Config = Readonly<z.infer<typeof envSchema>>;

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

/**
 * Parses the process environment once, at startup. The error names the
 * variables that failed but never echoes their values, which may be secrets.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const invalidNames = [...new Set(result.error.issues.map((issue) => issue.path.join(".")))];
    throw new ConfigError(`Invalid environment variables: ${invalidNames.join(", ")}`);
  }
  return Object.freeze(result.data);
}
