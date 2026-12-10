import { z } from "zod";

const DEFAULT_POOL_MAX = 5;
const MAX_POOL_MAX = 50;
const DEFAULT_PROVIDER_TIMEOUT_MS = 10_000;
const MAX_PROVIDER_TIMEOUT_MS = 30_000;
const MIN_PROVIDER_TIMEOUT_MS = 100;
const DEFAULT_PROVIDER_RETRIES = 2;
const MAX_PROVIDER_RETRIES = 2;
// Hosts a plain-http provider address may point at: the machine itself, or
// the simulator's name on the Compose network.
const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]", "provider-simulator"];

/** Environment of every service that talks to Postgres. */
export const databaseEnv = {
  /**
   * Connection string of the role the service runs as: the application role
   * for the API, the system role for webhooks and worker. Never the role that
   * runs migrations.
   */
  DATABASE_URL: z.string().min(1),
  // Pool size x maximum instances must stay under the Postgres connection limit.
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(MAX_POOL_MAX).default(DEFAULT_POOL_MAX),
};

/** Environment of every service that counts requests to limit them. */
export const rateLimitEnv = {
  /** Where the counters live, shared by every instance of every service. */
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
};

/**
 * In the cloud the counters cross a network the project does not own, so the
 * connection must be encrypted (threat model F17). Locally the Compose Redis
 * is on a private network and plain `redis://` is fine.
 */
export function requireTlsRedisInCloud(
  env: { RUNTIME: "local" | "cloud"; REDIS_URL: string },
  context: z.RefinementCtx,
): void {
  if (env.RUNTIME === "cloud" && !env.REDIS_URL.startsWith("rediss://")) {
    context.addIssue({
      code: "custom",
      path: ["REDIS_URL"],
      message: "in the cloud Redis is reached over TLS (rediss://)",
    });
  }
}

/**
 * In the cloud the provider is Stripe itself: no other address may receive the
 * secret key there, not even the simulator's.
 */
export function requireStripeInCloud(
  env: { RUNTIME: "local" | "cloud"; STRIPE_API_BASE_URL?: string | undefined },
  context: z.RefinementCtx,
): void {
  if (env.RUNTIME === "cloud" && env.STRIPE_API_BASE_URL !== undefined) {
    context.addIssue({
      code: "custom",
      path: ["STRIPE_API_BASE_URL"],
      message: "in the cloud payments go to Stripe itself: leave it unset",
    });
  }
}

/** Environment of every service that calls the payment provider. */
export const providerEnv = {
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
};

const MS_PER_SECOND = 1000;

/**
 * How long after a refund was written a retry with the same client key may
 * call the provider again (see refunds/create.ts). Kept here so the worker's
 * reconciliation window can be derived from it: the two must never overlap.
 */
export const REFUND_RETRY_WINDOW_SECONDS = 120;

/**
 * Provider calls one `createRefund` makes in the worst case: the Checkout
 * Session is retrieved for its payment intent, then the refund is created
 * (see payments/stripe.ts). Each is retried independently by the SDK.
 */
export const PROVIDER_CALLS_PER_REFUND = 2;

// Slack for the SDK's backoff between retries, which is not counted in
// attempts x timeout. A few seconds per retry, rounded well up.
const REFUND_RECONCILE_MARGIN_SECONDS = 30;

/**
 * The earliest, counting from when a refund was written, that reconciliation
 * may safely act on a refund the API left `created`. Before this, the API's
 * own attempt (a retry accepted at the end of the retry window, then the two
 * provider calls it makes) could still be in flight; acting then could mark a
 * refund failed that is about to succeed at the provider. Both services must
 * share these provider settings for the bound to hold, which the deployment
 * does (ADR 0010).
 */
export function minSafeRefundReconcileSeconds(timeoutMs: number, maxRetries: number): number {
  const oneCallSeconds = Math.ceil(((maxRetries + 1) * timeoutMs) / MS_PER_SECOND);
  return (
    REFUND_RETRY_WINDOW_SECONDS +
    PROVIDER_CALLS_PER_REFUND * oneCallSeconds +
    REFUND_RECONCILE_MARGIN_SECONDS
  );
}

const MIN_SIGNING_KEY_LENGTH = 32;
const SIGNING_KEY_BYTES = 32;
/** The key Compose gives every service on a development machine. Public: never accepted in the cloud. */
export const LOCAL_WEBHOOK_SIGNING_KEY = "local-webhook-signing-key-not-a-secret-0123456789";

/**
 * The key every outbound webhook endpoint's signing secret is derived from (ADR 0041), held by the
 * services that make or send them: the API shows a secret once, the worker signs with it.
 */
export const webhookSigningEnv = {
  WEBHOOK_SIGNING_KEY: z.string().min(MIN_SIGNING_KEY_LENGTH),
};

/** In the cloud the key is a real secret: 32 bytes of base64, and not the one every checkout has. */
export function requireWebhookSigningKeyInCloud(
  env: { RUNTIME: "local" | "cloud"; WEBHOOK_SIGNING_KEY: string },
  context: z.RefinementCtx,
): void {
  if (env.RUNTIME !== "cloud") {
    return;
  }
  const bytes = Buffer.from(env.WEBHOOK_SIGNING_KEY, "base64");
  if (
    env.WEBHOOK_SIGNING_KEY === LOCAL_WEBHOOK_SIGNING_KEY ||
    bytes.length < SIGNING_KEY_BYTES ||
    bytes.toString("base64") !== env.WEBHOOK_SIGNING_KEY
  ) {
    context.addIssue({
      code: "custom",
      path: ["WEBHOOK_SIGNING_KEY"],
      message: `in the cloud the webhook signing key must be ${SIGNING_KEY_BYTES} bytes of base64 and not the local one`,
    });
  }
}

const MIN_SESSION_MAX_AGE_SECONDS = 900;
const MAX_SESSION_MAX_AGE_SECONDS = 2_592_000;

/** How long a session may last (ADR 0047): 15 minutes to 30 days. An empty value is unset. */
export const sessionMaxAgeEnv = {
  SESSION_MAX_AGE_SECONDS: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce
      .number()
      .int()
      .min(MIN_SESSION_MAX_AGE_SECONDS)
      .max(MAX_SESSION_MAX_AGE_SECONDS)
      .optional(),
  ),
};

/** In the cloud a session must end: a person who signed in once may not stay in for ever. */
export function requireSessionMaxAgeInCloud(
  env: { RUNTIME: "local" | "cloud"; SESSION_MAX_AGE_SECONDS?: number | undefined },
  context: z.RefinementCtx,
): void {
  if (env.RUNTIME === "cloud" && env.SESSION_MAX_AGE_SECONDS === undefined) {
    context.addIssue({
      code: "custom",
      path: ["SESSION_MAX_AGE_SECONDS"],
      message: "in the cloud a session must have a longest age",
    });
  }
}
