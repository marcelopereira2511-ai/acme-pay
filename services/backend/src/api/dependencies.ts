import type pg from "pg";
import { createTokenVerifier, remoteKeys, type TokenVerifier } from "../auth/identity.ts";
import { createPool } from "../db/pool.ts";
import type { PaymentProvider } from "../payments/provider.ts";
import { createStripeProvider } from "../payments/stripe.ts";
import type { ApiConfig } from "./config.ts";

/** Everything the API talks to. Tests pass their own; production builds it from config. */
export interface ApiDependencies {
  readonly pool: pg.Pool;
  readonly verifyToken: TokenVerifier;
  readonly now: () => Date;
  readonly stepUpMaxAgeSeconds: number;
  readonly provider: PaymentProvider;
  /** Where the customer returns after paying. */
  readonly publicWebUrl: string;
}

export function createApiDependencies(
  config: ApiConfig,
  onDatabaseIdleError: (error: Error) => void,
): ApiDependencies {
  return {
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
