import type { Redis } from "ioredis";
import type pg from "pg";
import {
  createTokenVerifier,
  remoteKeys,
  type TokenVerifier,
  type TokenVerifierOptions,
} from "../auth/identity.ts";
import { createIdentityAdmin, type IdentityAdmin } from "../auth/identity-admin.ts";
import { createPool } from "../db/pool.ts";
import type { PaymentProvider } from "../payments/provider.ts";
import { createStripeProvider } from "../payments/stripe.ts";
import { createRateLimitRedis } from "../shared/rate-limit.ts";
import { createAgentsClient, type SupportAgent } from "./agents-client.ts";
import { AI_LIMITS, type AiBudget, redisAiBudget } from "./ai-budget.ts";
import type { ApiConfig } from "./config.ts";
import type { ApiRateLimits } from "./rate-limits.ts";

const IDENTITY_ADMIN_TIMEOUT_MS = 10_000;
// A model can take a while; the dashboard waits no longer than this.
const AGENTS_TIMEOUT_MS = 30_000;

/** Everything the API talks to. Tests pass their own; production builds it from config. */
export interface ApiDependencies {
  readonly pool: pg.Pool;
  readonly verifyToken: TokenVerifier;
  readonly now: () => Date;
  readonly stepUpMaxAgeSeconds: number;
  readonly provider: PaymentProvider;
  /**
   * Deletes a person's login at the identity provider. Unset when no admin key
   * is configured: account erasure then answers that it is unavailable.
   */
  readonly identityAdmin?: IdentityAdmin;
  /** Where the customer returns after paying. */
  readonly publicWebUrl: string;
  /** Shared counters for the rate limits. Unset: counted in this process (tests). */
  readonly rateLimitRedis?: Redis;
  /** Unset: the defaults. Tests pass small budgets. */
  readonly rateLimits?: ApiRateLimits;
  /** The most rows one CSV export holds. Unset: the default. Tests pass a small one. */
  readonly exportMaxRows?: number;
  /** The support assistant. Unset when no agents service is configured. */
  readonly supportAgent?: SupportAgent;
  /** What a question to a model may cost (ADR 0046): required, so no route can forget it. */
  readonly aiBudget: AiBudget;
  /** Outbound webhooks (ADR 0041): what an endpoint's secret is derived from, and where it may point. */
  readonly webhooks: WebhookSettings;
}

export interface WebhookSettings {
  /** The key every endpoint's signing secret is derived from. */
  readonly signingKey: string;
  /** A development machine: plain http, and the machine itself, are accepted as an address. */
  readonly allowInsecureLocal: boolean;
}

/** What the token verifier is told: the issuer's settings, and how long a session may last (ADR 0047). */
export function tokenVerifierOptionsOf(config: {
  readonly AUTH_ISSUER: string;
  readonly AUTH_AUDIENCE: string;
  readonly AUTH_JWKS_URL: string;
  readonly SESSION_MAX_AGE_SECONDS?: number | undefined;
}): TokenVerifierOptions {
  return {
    issuer: config.AUTH_ISSUER,
    audience: config.AUTH_AUDIENCE,
    keys: remoteKeys(config.AUTH_JWKS_URL),
    ...(config.SESSION_MAX_AGE_SECONDS === undefined
      ? {}
      : { maxSessionAgeSeconds: config.SESSION_MAX_AGE_SECONDS }),
  };
}

/** The cloud accepts only addresses on the public internet; a laptop also its own machine. */
export function webhookSettingsOf(config: {
  readonly RUNTIME: "local" | "cloud";
  readonly WEBHOOK_SIGNING_KEY: string;
}): WebhookSettings {
  return {
    signingKey: config.WEBHOOK_SIGNING_KEY,
    allowInsecureLocal: config.RUNTIME === "local",
  };
}

function supportAgentFor(config: ApiConfig): SupportAgent | undefined {
  if (config.AGENTS_URL === undefined) {
    return undefined;
  }
  return createAgentsClient({
    url: config.AGENTS_URL,
    credentials:
      config.AGENTS_TOKEN === undefined
        ? { kind: "google" }
        : { kind: "token", token: config.AGENTS_TOKEN },
    timeoutMs: AGENTS_TIMEOUT_MS,
  });
}

export function createApiDependencies(
  config: ApiConfig,
  onDatabaseIdleError: (error: Error) => void,
  onRateLimitStoreError: (error: Error) => void,
): ApiDependencies {
  const supportAgent = supportAgentFor(config);
  const rateLimitRedis = createRateLimitRedis(config.REDIS_URL, onRateLimitStoreError);
  return {
    rateLimitRedis,
    aiBudget: redisAiBudget(rateLimitRedis, AI_LIMITS),
    pool: createPool({
      databaseUrl: config.DATABASE_URL,
      maxConnections: config.DATABASE_POOL_MAX,
      applicationName: "acme-pay-api",
      onIdleError: onDatabaseIdleError,
    }),
    verifyToken: createTokenVerifier(tokenVerifierOptionsOf(config)),
    now: () => new Date(),
    stepUpMaxAgeSeconds: config.STEP_UP_MAX_AGE_SECONDS,
    provider: createStripeProvider({
      secretKey: config.STRIPE_SECRET_KEY,
      baseUrl: config.STRIPE_API_BASE_URL,
      timeoutMs: config.PROVIDER_TIMEOUT_MS,
      maxRetries: config.PROVIDER_MAX_RETRIES,
    }),
    ...(config.AUTH_ADMIN_KEY === undefined
      ? {}
      : {
          identityAdmin: createIdentityAdmin({
            issuer: config.AUTH_ISSUER,
            secretKey: config.AUTH_ADMIN_KEY,
            timeoutMs: IDENTITY_ADMIN_TIMEOUT_MS,
          }),
        }),
    publicWebUrl: config.PUBLIC_WEB_URL.replace(/\/+$/, ""),
    webhooks: webhookSettingsOf(config),
    ...(supportAgent === undefined ? {} : { supportAgent }),
  };
}
