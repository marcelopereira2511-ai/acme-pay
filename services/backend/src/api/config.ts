import { z } from "zod";
import { baseEnvSchema, loadEnv } from "../shared/config.ts";

const DEFAULT_POOL_MAX = 5;
const MAX_POOL_MAX = 50;
const DEFAULT_STEP_UP_MAX_AGE_SECONDS = 300;
const MAX_STEP_UP_MAX_AGE_SECONDS = 3600;
const DEFAULT_PROVIDER_TIMEOUT_MS = 10_000;
const MAX_PROVIDER_TIMEOUT_MS = 30_000;
const MIN_PROVIDER_TIMEOUT_MS = 100;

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
  /**
   * Mollie API key. Only test-mode keys are accepted: this system must never
   * be able to move real money, whatever is put in its environment.
   */
  MOLLIE_API_KEY: z.string().regex(/^test_[A-Za-z0-9_]+$/),
  /** The provider's API, or the simulator's address in local development. */
  MOLLIE_API_BASE_URL: z.url().default("https://api.mollie.com/v2"),
  PROVIDER_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(MIN_PROVIDER_TIMEOUT_MS)
    .max(MAX_PROVIDER_TIMEOUT_MS)
    .default(DEFAULT_PROVIDER_TIMEOUT_MS),
  /** Public address of the dashboards; the customer returns there after paying. */
  PUBLIC_WEB_URL: z.url(),
  /** Public address the provider notifies. Optional until phase 3. */
  PROVIDER_WEBHOOK_URL: z.url().optional(),
});

export type ApiConfig = Readonly<z.infer<typeof apiEnvSchema>>;

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  return loadEnv(apiEnvSchema, env);
}
