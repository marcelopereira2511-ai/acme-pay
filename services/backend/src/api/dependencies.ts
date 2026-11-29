import type { Redis } from "ioredis";
import type pg from "pg";
import { createTokenVerifier, remoteKeys, type TokenVerifier } from "../auth/identity.ts";
import { createPool } from "../db/pool.ts";
import type { PaymentProvider } from "../payments/provider.ts";
import { createStripeProvider } from "../payments/stripe.ts";
import { createRateLimitRedis } from "../shared/rate-limit.ts";
import type { ApiConfig } from "./config.ts";
import type { ApiRateLimits } from "./rate-limits.ts";

/** Everything the API talks to. Tests pass their own; production builds it from config. */
export interface ApiDependencies {
  readonly pool: pg.Pool;
  readonly verifyToken: TokenVerifier;
  readonly now: () => Date;
  readonly stepUpMaxAgeSeconds: number;
  readonly provider: PaymentProvider;
  /** Where the customer returns after paying. */
  readonly publicWebUrl: string;
  /** Shared counters for the rate limits. Unset: counted in this process (tests). */
  readonly rateLimitRedis?: Redis;
  /** Unset: the defaults. Tests pass small budgets. */
  readonly rateLimits?: ApiRateLimits;
}

export function createApiDependencies(
  config: ApiConfig,
  onDatabaseIdleError: (error: Error) => void,
  onRateLimitStoreError: (error: Error) => void,
): ApiDependencies {
  return {
    rateLimitRedis: createRateLimitRedis(config.REDIS_URL, onRateLimitStoreError),
    pool: createPool({
      databaseUrl: config.DATABASE_URL,
      maxConnections: config.DATABASE_POOL_MAX,
      applicationName: "acme-pay-api",
      onIdleError: onDatabaseIdleError,
    }),
    verifyToken: createTokenVerifier({
      issuer: config.AUTH_ISSUER,
      audience: config.AUTH_AUDIENCE,
      keys: remoteKeys(config.AUTH_JWKS_URL),
    }),
    now: () => new Date(),
    stepUpMaxAgeSeconds: config.STEP_UP_MAX_AGE_SECONDS,
    provider: createStripeProvider({
      secretKey: config.STRIPE_SECRET_KEY,
      baseUrl: config.STRIPE_API_BASE_URL,
      timeoutMs: config.PROVIDER_TIMEOUT_MS,
      maxRetries: config.PROVIDER_MAX_RETRIES,
    }),
    publicWebUrl: config.PUBLIC_WEB_URL.replace(/\/+$/, ""),
  };
}
