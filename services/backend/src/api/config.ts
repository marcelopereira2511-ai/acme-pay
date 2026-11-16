import { z } from "zod";
import { baseEnvSchema, loadEnv } from "../shared/config.ts";

const DEFAULT_POOL_MAX = 5;
const MAX_POOL_MAX = 50;
const DEFAULT_STEP_UP_MAX_AGE_SECONDS = 300;
const MAX_STEP_UP_MAX_AGE_SECONDS = 3600;
const DEFAULT_PROVIDER_TIMEOUT_MS = 10_000;
const MAX_PROVIDER_TIMEOUT_MS = 30_000;
const MIN_PROVIDER_TIMEOUT_MS = 100;
const DEFAULT_PROVIDER_RETRIES = 2;
const MAX_PROVIDER_RETRIES = 2;
// Hosts a plain-http provider address may point at: the machine itself, or
// the simulator's name on the Compose network.
const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]", "provider-simulator"];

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
   * Stripe secret key. Only test-mode keys are accepted: this system must
   * never be able to move real money, whatever is put in its environment.
   */
  STRIPE_SECRET_KEY: z.string().regex(/^(sk|rk)_test_[A-Za-z0-9]+$/),
  /**
   * Unset for Stripe itself. The simulator's address in local development.
   * The secret key is sent to this address, so anything beyond https without
   * a path, or plain http to a local host, is refused.
   */
  STRIPE_API_BASE_URL: z
    .url()
    .optional()
    .refine((value) => {
      if (value === undefined) {
        return true;
      }
      const url = new URL(value);
      const isLocalHost = LOCAL_HOSTNAMES.includes(url.hostname);
      const isAllowedScheme =
        url.protocol === "https:" || (url.protocol === "http:" && isLocalHost);
      return isAllowedScheme && url.pathname === "/" && url.search === "";
    }),
  PROVIDER_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(MIN_PROVIDER_TIMEOUT_MS)
    .max(MAX_PROVIDER_TIMEOUT_MS)
    .default(DEFAULT_PROVIDER_TIMEOUT_MS),
  // Bounded so that the slowest call (attempts x timeout) stays under the
  // idempotency lock in payments/create.ts.
  PROVIDER_MAX_RETRIES: z.coerce
    .number()
    .int()
    .min(0)
    .max(MAX_PROVIDER_RETRIES)
    .default(DEFAULT_PROVIDER_RETRIES),
  /** Public address of the dashboards; the customer returns there after paying. */
  PUBLIC_WEB_URL: z.url(),
});

export type ApiConfig = Readonly<z.infer<typeof apiEnvSchema>>;

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  return loadEnv(apiEnvSchema, env);
}
