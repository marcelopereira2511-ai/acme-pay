import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import type pg from "pg";
import { type VerifiedEvent, verifyWebhook } from "../payments/stripe-webhooks.ts";
import type { Config } from "../shared/config.ts";
import { HttpError } from "../shared/errors.ts";
import { addRateLimit, addressKey, registerRateLimiter } from "../shared/rate-limit.ts";
import { buildServer } from "../shared/server.ts";

const HTTP_BAD_REQUEST = 400;
const SIGNATURE_HEADER = "stripe-signature";

export interface WebhooksRateLimits {
  /** Per address. Stripe sends a handful a second at most; this is far above that. */
  readonly ipPerMinute: number;
}

export const WEBHOOKS_RATE_LIMITS: WebhooksRateLimits = { ipPerMinute: 300 };

/** Everything the webhook receiver talks to. Tests pass their own. */
export interface WebhooksDependencies {
  /** Connected as the system role. */
  readonly pool: pg.Pool;
  readonly webhookSecret: string;
  readonly toleranceSeconds: number;
  readonly now: () => Date;
  /** Shared counters for the rate limit. Unset: counted in this process (tests). */
  readonly rateLimitRedis?: Redis;
  /** Unset: the defaults. Tests pass small budgets. */
  readonly rateLimits?: WebhooksRateLimits;
}

/**
 * Stores the event once. The provider's event id is unique in the inbox, so a
 * notification delivered a second time lands on the row it already has: it is
 * counted there and never queued again. Returns whether it was a duplicate.
 */
async function storeEvent(pool: pg.Pool, event: VerifiedEvent): Promise<boolean> {
  const stored = await pool.query<{ is_duplicate: boolean }>(
    `INSERT INTO webhook_inbox (provider_event_id, event_type, payload, provider_created_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (provider_event_id) DO UPDATE
       SET duplicate_count = webhook_inbox.duplicate_count + 1, last_received_at = now()
     RETURNING duplicate_count > 0 AS is_duplicate`,
    [event.id, event.type, JSON.stringify(event.payload), event.createdAt],
  );
  return stored.rows[0]?.is_duplicate ?? false;
}

/**
 * Receives provider notifications and stores them in the inbox. Kept apart
 * from the API so a webhook storm cannot starve it.
 *
 * It does as little as possible before answering: check the signature, write
 * one row, say 200. Acting on the event is the worker's job. The provider
 * retries anything that is not a 2xx, so an event is acknowledged only after
 * it is safely stored, and a failure to store it is answered with an error.
 */
export function buildWebhooksServer(config: Config, deps: WebhooksDependencies): FastifyInstance {
  const app = buildServer("webhooks", config);

  const limits = deps.rateLimits ?? WEBHOOKS_RATE_LIMITS;

  app.addHook("onClose", async () => {
    await deps.pool.end();
  });

  registerRateLimiter(app, "webhooks", deps.rateLimitRedis);
  // This is the only service reachable from the internet that writes to the
  // database with nothing in front of it but a signature. If the counters are
  // down it refuses: Stripe retries for days, and reconciliation covers the gap.
  addRateLimit(app, {
    name: "ip",
    resolve: (request) => ({ key: addressKey(request), perMinute: limits.ipPerMinute }),
    onStoreFailure: "refuse",
  });

  app.register(async (stripe) => {
    // The signature covers the exact bytes sent, so the body is kept as it
    // arrived instead of being parsed by the framework.
    stripe.addContentTypeParser(
      "application/json",
      { parseAs: "buffer" },
      (_request, body, done) => {
        done(null, body);
      },
    );

    stripe.post("/webhooks/stripe", async (request) => {
      const signature = request.headers[SIGNATURE_HEADER];
      const verification = verifyWebhook(
        Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0),
        typeof signature === "string" ? signature : undefined,
        deps.webhookSecret,
        deps.toleranceSeconds,
        deps.now(),
      );
      if (verification.kind === "invalid_signature") {
        // One answer for a missing, wrong or expired signature.
        throw new HttpError(HTTP_BAD_REQUEST, "invalid_signature", "Invalid signature");
      }
      if (verification.kind === "live_mode") {
        throw new HttpError(HTTP_BAD_REQUEST, "live_mode_refused", "Live mode is not served");
      }
      if (verification.kind === "invalid_event") {
        throw new HttpError(HTTP_BAD_REQUEST, "invalid_event", "Unreadable event");
      }

      const isDuplicate = await storeEvent(deps.pool, verification.event);
      request.log.info(
        { event_id: verification.event.id, event_type: verification.event.type, isDuplicate },
        "webhook stored",
      );
      return { received: true, duplicate: isDuplicate };
    });
  });

  return app;
}
