import { z } from "zod";
import { baseEnvSchema, loadEnv } from "../shared/config.ts";

const DEFAULT_POOL_MAX = 5;
const MAX_POOL_MAX = 50;
const DEFAULT_STEP_UP_MAX_AGE_SECONDS = 300;
const MAX_STEP_UP_MAX_AGE_SECONDS = 3600;

const apiEnvSchema = baseEnvSchema.extend({
  /** Connection string of the application role. Never the role that runs migrations. */
  DATABASE_URL: z.string().min(1),
  // Pool size x maximum instances must stay under the Postgres connection limit.
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(MAX_POOL_MAX).default(DEFAULT_POOL_MAX),
  /** Supabase Auth issuer, for example https://<ref>.supabase.co/auth/v1 */
  AUTH_ISSUER: z.url(),
  /** Where the issuer publishes its public signing keys. */
  AUTH_JWKS_URL: z.url(),
  AUTH_AUDIENCE: z.string().min(1).default("authenticated"),
  /** How old the second-factor verification may be for a sensitive action. */
  STEP_UP_MAX_AGE_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_STEP_UP_MAX_AGE_SECONDS)
    .default(DEFAULT_STEP_UP_MAX_AGE_SECONDS),
});

export type ApiConfig = Readonly<z.infer<typeof apiEnvSchema>>;

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  return loadEnv(apiEnvSchema, env);
}
