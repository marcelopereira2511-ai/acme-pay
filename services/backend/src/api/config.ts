import { z } from "zod";
import { baseEnvSchema, loadEnv } from "../shared/config.ts";
import {
  databaseEnv,
  providerEnv,
  rateLimitEnv,
  requireSessionMaxAgeInCloud,
  requireStripeInCloud,
  requireTlsRedisInCloud,
  requireWebhookSigningKeyInCloud,
  sessionMaxAgeEnv,
  webhookSigningEnv,
} from "../shared/service-config.ts";

const DEFAULT_STEP_UP_MAX_AGE_SECONDS = 300;
const MAX_STEP_UP_MAX_AGE_SECONDS = 3600;
const MIN_ADMIN_KEY_LENGTH = 20;
const LOCAL_ISSUER_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];
const ISSUER_PATH_SUFFIX = "/auth/v1";

/**
 * The admin key is sent to the issuer's address, so that address must be one
 * the key can safely go to: https, or plain http to the machine itself, with no
 * query, no fragment (it would swallow the admin path the address is built
 * from), no credentials in it (`fetch` refuses such an address, which would turn
 * every erasure into a failure after the data is gone), and ending where
 * Supabase's auth API lives. An address that is not a URL at all is simply not
 * acceptable: the issuer's own check names it.
 */
function issuerAcceptsAdminKey(issuer: string): boolean {
  if (!URL.canParse(issuer)) {
    return false;
  }
  const url = new URL(issuer);
  const isLocal = LOCAL_ISSUER_HOSTNAMES.includes(url.hostname);
  const schemeIsSafe = url.protocol === "https:" || (url.protocol === "http:" && isLocal);
  const hasNothingElse =
    url.search === "" && url.hash === "" && url.username === "" && url.password === "";
  return (
    schemeIsSafe && hasNothingElse && url.pathname.replace(/\/+$/, "").endsWith(ISSUER_PATH_SUFFIX)
  );
}

// An empty value counts as unset: Compose passes `${AUTH_ADMIN_KEY:-}` as an empty string.
const emptyIsUnset = (value: unknown) => (value === "" ? undefined : value);
const MIN_AGENTS_TOKEN_LENGTH = 24;
const optionalAdminKey = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(MIN_ADMIN_KEY_LENGTH).regex(/^\S+$/).optional(),
);

const apiEnvSchema = baseEnvSchema
  .extend({
    ...databaseEnv,
    ...rateLimitEnv,
    /** Supabase Auth issuer, for example https://<ref>.supabase.co/auth/v1 */
    AUTH_ISSUER: z.url(),
    /** Where the issuer publishes its public signing keys. */
    AUTH_JWKS_URL: z.url(),
    AUTH_AUDIENCE: z.string().min(1).default("authenticated"),
    /**
     * Secret key of the Supabase project, used only to delete a person's login
     * when they erase their account (ADR 0017). Held by the API alone. Unset:
     * the API runs and erasure answers that it is unavailable.
     */
    AUTH_ADMIN_KEY: optionalAdminKey,
    /** How old the second-factor verification may be for a sensitive action. */
    STEP_UP_MAX_AGE_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_STEP_UP_MAX_AGE_SECONDS)
      .default(DEFAULT_STEP_UP_MAX_AGE_SECONDS),
    ...providerEnv,
    ...webhookSigningEnv,
    ...sessionMaxAgeEnv,
    /** Public address of the dashboards; the customer returns there after paying. */
    PUBLIC_WEB_URL: z.url(),
    /**
     * The agents service (ADR 0024). Unset: the support assistant answers that it
     * is unavailable.
     */
    AGENTS_URL: z.preprocess(emptyIsUnset, z.url().optional()),
    /** Shared secret for the agents service on the laptop. In the cloud, Google's identity. */
    AGENTS_TOKEN: z.preprocess(
      emptyIsUnset,
      z.string().min(MIN_AGENTS_TOKEN_LENGTH).regex(/^\S+$/).optional(),
    ),
  })
  .superRefine((env, context) => {
    requireTlsRedisInCloud(env, context);
    requireStripeInCloud(env, context);
    requireWebhookSigningKeyInCloud(env, context);
    requireSessionMaxAgeInCloud(env, context);
    if (env.AGENTS_URL !== undefined) {
      if (env.RUNTIME === "cloud" && !env.AGENTS_URL.startsWith("https://")) {
        context.addIssue({ code: "custom", path: ["AGENTS_URL"], message: "https in the cloud" });
      }
      if (env.RUNTIME === "cloud" && env.AGENTS_TOKEN !== undefined) {
        context.addIssue({
          code: "custom",
          path: ["AGENTS_TOKEN"],
          message: "in the cloud the agents service is reached with the API's own identity",
        });
      }
      if (env.RUNTIME === "local" && env.AGENTS_TOKEN === undefined) {
        context.addIssue({
          code: "custom",
          path: ["AGENTS_TOKEN"],
          message: "the agents service needs a token on the laptop",
        });
      }
    }
    // The keys that decide who anybody is must not be fetched in the clear (F10).
    if (env.RUNTIME === "cloud" && new URL(env.AUTH_JWKS_URL).protocol !== "https:") {
      context.addIssue({
        code: "custom",
        path: ["AUTH_JWKS_URL"],
        message: "in the cloud the signing keys are fetched over https",
      });
    }
    if (env.AUTH_ADMIN_KEY !== undefined && !issuerAcceptsAdminKey(env.AUTH_ISSUER)) {
      context.addIssue({
        code: "custom",
        path: ["AUTH_ADMIN_KEY"],
        message:
          "the key is sent to AUTH_ISSUER, which must be https (or local) and end in /auth/v1",
      });
    }
  });

export type ApiConfig = Readonly<z.infer<typeof apiEnvSchema>>;

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  return loadEnv(apiEnvSchema, env);
}
