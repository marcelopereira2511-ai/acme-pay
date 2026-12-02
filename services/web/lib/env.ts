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
export function getAltchaSecret(): string {
  const parsed = altchaSecretSchema.safeParse(process.env.ALTCHA_HMAC_SECRET);
  if (!parsed.success) {
    throw new ConfigError("ALTCHA_HMAC_SECRET is not set, or is shorter than 32 characters");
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
