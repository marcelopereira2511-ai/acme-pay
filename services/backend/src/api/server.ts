import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Config } from "../shared/config.ts";
import { unauthenticated } from "../shared/errors.ts";
import { addRateLimit, registerRateLimiter } from "../shared/rate-limit.ts";
import { buildServer } from "../shared/server.ts";
import type { ApiDependencies } from "./dependencies.ts";
import { API_RATE_LIMITS, resolveUserLimit } from "./rate-limits.ts";
import { registerAccountRoutes } from "./routes/account.ts";
import { registerAuditRoutes } from "./routes/audit.ts";
import { registerBalanceRoutes } from "./routes/balance.ts";
import { registerDataRightsRoutes } from "./routes/data-rights.ts";
import { registerDisputeRoutes } from "./routes/disputes.ts";
import { registerExportRoutes } from "./routes/exports.ts";
import { registerInvitationRoutes } from "./routes/invitations.ts";
import { registerMerchantRoutes } from "./routes/merchant.ts";
import { registerMerchantCreationRoutes } from "./routes/merchants.ts";
import { registerNotificationRoutes } from "./routes/notifications.ts";
import { registerPaymentRoutes } from "./routes/payments.ts";
import { registerPayoutRoutes } from "./routes/payouts.ts";
import { registerRecoveryRoutes } from "./routes/recovery.ts";
import { registerRefundRoutes } from "./routes/refunds.ts";
import { registerReportRoutes } from "./routes/reports.ts";
import { registerReviewRoutes } from "./routes/reviews.ts";
import { registerSupportRoutes } from "./routes/support.ts";
import { registerTeamRoutes } from "./routes/team.ts";
import { registerWebhookEndpointRoutes } from "./routes/webhook-endpoints.ts";
import { registerWebhookRoutes } from "./routes/webhooks.ts";

const BEARER_PREFIX = "Bearer ";

function bearerToken(request: FastifyRequest): string {
  const header = request.headers.authorization;
  if (header === undefined || !header.startsWith(BEARER_PREFIX)) {
    throw unauthenticated();
  }
  return header.slice(BEARER_PREFIX.length);
}

/**
 * Merchant-facing API. Everything under /v1 requires a valid token; the
 * health check is the only public route.
 */
export function buildApiServer(config: Config, deps: ApiDependencies): FastifyInstance {
  const app = buildServer("api", config);

  const limits = deps.rateLimits ?? API_RATE_LIMITS;

  app.addHook("onClose", async () => {
    await deps.pool.end();
  });

  registerRateLimiter(app, "api", deps.rateLimitRedis);

  app.register(
    async (v1) => {
      v1.decorateRequest("identity", undefined);
      v1.addHook("onRequest", async (request) => {
        request.identity = await deps.verifyToken(bearerToken(request));
      });
      // After the token is verified, so the budget follows the person. There is
      // no per-address limit: the dashboard calls from one address, so it would
      // be one budget for every user of it. If the counters are down, serve:
      // the token check, the step-up rule and the database constraints still
      // stand, and this layer only slows abuse down.
      addRateLimit(v1, {
        name: "user",
        resolve: (request) => {
          if (request.identity === undefined) {
            throw new Error("the user limit ran before the token was verified");
          }
          return resolveUserLimit(request, request.identity.userId, limits);
        },
        onStoreFailure: "allow",
      });

      registerAccountRoutes(v1, deps);
      registerDataRightsRoutes(v1, deps);
      registerRecoveryRoutes(v1, deps);
      registerMerchantRoutes(v1, deps);
      registerMerchantCreationRoutes(v1, deps);
      registerInvitationRoutes(v1, deps);
      registerTeamRoutes(v1, deps);
      registerPaymentRoutes(v1, deps);
      registerRefundRoutes(v1, deps);
      registerWebhookRoutes(v1, deps);
      registerWebhookEndpointRoutes(v1, deps);
      registerAuditRoutes(v1, deps);
      registerExportRoutes(v1, deps);
      registerReviewRoutes(v1, deps);
      registerBalanceRoutes(v1, deps);
      registerPayoutRoutes(v1, deps);
      registerDisputeRoutes(v1, deps);
      registerNotificationRoutes(v1, deps);
      registerSupportRoutes(v1, deps);
      registerReportRoutes(v1, deps);
    },
    { prefix: "/v1" },
  );

  return app;
}
