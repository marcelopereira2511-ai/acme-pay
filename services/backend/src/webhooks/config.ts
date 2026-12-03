import { z } from "zod";
import { baseEnvSchema, loadEnv } from "../shared/config.ts";
import { databaseEnv, rateLimitEnv, requireTlsRedisInCloud } from "../shared/service-config.ts";

const DEFAULT_TOLERANCE_SECONDS = 300;
const MAX_TOLERANCE_SECONDS = 600;

const webhooksEnvSchema = baseEnvSchema
  .extend({
    ...databaseEnv,
    ...rateLimitEnv,
    /**
     * The secret Stripe signs notifications with. It is the only thing that
     * tells a notification from Stripe apart from one made up by anybody who
     * knows this service's address, so the service does not start without it.
     */
    STRIPE_WEBHOOK_SECRET: z.string().regex(/^whsec_[A-Za-z0-9+/=_-]{8,}$/),
    /** How old a signature may be. Older requests are replays and are refused. */
    WEBHOOK_TOLERANCE_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_TOLERANCE_SECONDS)
      .default(DEFAULT_TOLERANCE_SECONDS),
  })
  .superRefine(requireTlsRedisInCloud);

export type WebhooksConfig = Readonly<z.infer<typeof webhooksEnvSchema>>;

export function loadWebhooksConfig(env: NodeJS.ProcessEnv = process.env): WebhooksConfig {
  return loadEnv(webhooksEnvSchema, env);
}
