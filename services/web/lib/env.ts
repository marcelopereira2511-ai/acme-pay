import "server-only";

import { z } from "zod";

/**
 * Server-only configuration. The Supabase values are public (the publishable
 * key is protected by row-level security on the backend, never by being
 * secret), but auth runs entirely server-side, so nothing here is read in the
 * browser. Read lazily so a preview build without a Supabase project still
 * loads; the Supabase clients demand it when used.
 */
const publicEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

export function getSupabaseEnv(): PublicEnv {
  const parsed = publicEnvSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  });
  if (!parsed.success) {
    throw new ConfigError(
      "Supabase is not configured: set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    );
  }
  return parsed.data;
}

const altchaSecretSchema = z.string().min(32);

/**
 * The secret that signs the proof-of-work challenges in front of sign-in. Read
 * lazily, like the Supabase values, so a build that never signs anyone in (the
 * preview) does not need it. At least 32 characters.
 */
export function getAltchaSecret(env: EnvValues = process.env): string {
  const parsed = altchaSecretSchema.safeParse(env.ALTCHA_HMAC_SECRET);
  if (!parsed.success) {
    throw new ConfigError("ALTCHA_HMAC_SECRET is not set, or is shorter than 32 characters");
  }
  // The Compose file's default is in the repository for anyone to read: in the
  // cloud it would let anybody sign their own challenges.
  if (isCloud(env) && parsed.data.includes(LOCAL_ONLY_MARK)) {
    throw new ConfigError("ALTCHA_HMAC_SECRET is the public local default; set a real one");
  }
  if (isCloud(env) && parsed.data.length < CLOUD_SECRET_MIN_LENGTH) {
    throw new ConfigError(
      `in the cloud ALTCHA_HMAC_SECRET must be at least ${CLOUD_SECRET_MIN_LENGTH} random characters`,
    );
  }
  return parsed.data;
}

const LOCAL_ONLY_MARK = "local_only";

type EnvValues = Readonly<Record<string, string | undefined>>;

// A secret typed by hand is rarely this long; generate it.
const CLOUD_SECRET_MIN_LENGTH = 48;

/**
 * Cloud Run sets K_SERVICE: there the cloud checks apply even if RUNTIME was
 * lost, and RUNTIME=local is refused, so a dropped setting cannot fail open.
 */
function isCloud(env: EnvValues): boolean {
  const onCloudRun = env.K_SERVICE !== undefined && env.K_SERVICE !== "";
  if (onCloudRun && env.RUNTIME !== undefined && env.RUNTIME !== "cloud") {
    throw new ConfigError("RUNTIME cannot be other than cloud on Cloud Run");
  }
  return onCloudRun || env.RUNTIME === "cloud";
}

/**
 * The address people reach the dashboard at, for the links it puts in e-mails
 * (a password reset). Configured, never read from the request: a link built from
 * the request's own Host header could point anywhere. Only an origin, because
 * paths are added to it; plain http is for the laptop, and the cloud needs TLS.
 */
export function getSiteUrl(env: EnvValues = process.env): string {
  const raw = env.SITE_URL;
  if (raw === undefined || raw === "") {
    throw new ConfigError("SITE_URL is not set");
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("SITE_URL is not an address");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ConfigError("SITE_URL must be an http or https address");
  }
  const isOnlyAnOrigin =
    url.username === "" &&
    url.password === "" &&
    url.pathname === "/" &&
    url.search === "" &&
    url.hash === "";
  if (!isOnlyAnOrigin) {
    throw new ConfigError(
      "SITE_URL must be only an origin: no path, query, fragment or credentials",
    );
  }
  if (isCloud(env) && url.protocol !== "https:") {
    throw new ConfigError("in the cloud SITE_URL must use https");
  }
  return url.origin;
}

/**
 * Where spent proof-of-work challenges are remembered across instances. Unset on
 * the laptop (one instance, remembered in memory). Required in the cloud, over
 * TLS, because there the dashboard runs on several instances (threat model F17).
 */
export function getSpentStoreUrl(env: EnvValues = process.env): string | undefined {
  const value = env.REDIS_URL === "" ? undefined : env.REDIS_URL;
  if (value === undefined) {
    if (isCloud(env)) {
      throw new ConfigError("REDIS_URL is required in the cloud, to remember spent challenges");
    }
    return undefined;
  }
  const parsed = z.url({ protocol: /^rediss?$/ }).safeParse(value);
  if (!parsed.success) {
    throw new ConfigError("REDIS_URL is not a redis:// or rediss:// address");
  }
  if (isCloud(env) && !parsed.data.startsWith("rediss://")) {
    throw new ConfigError("in the cloud REDIS_URL must use TLS (rediss://)");
  }
  return parsed.data;
}

export function hasSupabaseEnv(): boolean {
  return (
    publicEnvSchema.safeParse({
      NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    }).success && !usePreviewFixtures
  );
}

/**
 * Server-only configuration. `API_URL` is where the dashboards read their data
 * (the backend API, never exposed to the browser). The preview flag swaps the
 * API and auth for in-memory sample data so the UI can be built and reviewed
 * without a live backend or a real sign-in; it is ignored in production.
 */
const serverEnvSchema = z.object({
  API_URL: z.url().default("http://127.0.0.1:8080"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  WEB_PREVIEW_FIXTURES: z.enum(["true", "false"]).default("false"),
});

const serverEnv = serverEnvSchema.parse(process.env);

export const apiUrl = serverEnv.API_URL.replace(/\/+$/, "");

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * True only outside production and only when explicitly asked for. As a second
 * guard against ever bypassing auth against a real backend, the preview flag is
 * refused unless the API is a loopback address: it is a local development aid,
 * nothing more.
 */
export const usePreviewFixtures = (() => {
  if (serverEnv.NODE_ENV === "production" || serverEnv.WEB_PREVIEW_FIXTURES !== "true") {
    return false;
  }
  if (!LOOPBACK.has(new URL(apiUrl).hostname)) {
    throw new ConfigError("WEB_PREVIEW_FIXTURES is only allowed with a loopback API_URL");
  }
  return true;
})();
