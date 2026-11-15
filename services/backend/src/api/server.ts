import type { FastifyInstance } from "fastify";
import type { Config } from "../shared/config.ts";
import { buildServer } from "../shared/server.ts";

/**
 * Merchant-facing API: payments, refunds, ledger, API keys and team.
 * Routes live under /v1 and arrive from phase 1 on.
 */
export function buildApiServer(config: Config): FastifyInstance {
  return buildServer("api", config);
}
