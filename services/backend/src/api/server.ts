import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Config } from "../shared/config.ts";
import { unauthenticated } from "../shared/errors.ts";
import { buildServer } from "../shared/server.ts";
import type { ApiDependencies } from "./dependencies.ts";
import { registerAccountRoutes } from "./routes/account.ts";
import { registerMerchantRoutes } from "./routes/merchant.ts";
import { registerPaymentRoutes } from "./routes/payments.ts";
import { registerRefundRoutes } from "./routes/refunds.ts";
import { registerTeamRoutes } from "./routes/team.ts";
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

  app.addHook("onClose", async () => {
    await deps.pool.end();
  });

  app.register(
    async (v1) => {
      v1.decorateRequest("identity", undefined);
      v1.addHook("onRequest", async (request) => {
        request.identity = await deps.verifyToken(bearerToken(request));
      });

      registerAccountRoutes(v1, deps);
      registerMerchantRoutes(v1, deps);
      registerTeamRoutes(v1, deps);
      registerPaymentRoutes(v1, deps);
      registerRefundRoutes(v1, deps);
      registerWebhookRoutes(v1, deps);
    },
    { prefix: "/v1" },
  );

  return app;
}
