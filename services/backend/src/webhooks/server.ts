import type { FastifyInstance } from "fastify";
import type { Config } from "../shared/config.ts";
import { buildServer } from "../shared/server.ts";

/**
 * Receives provider notifications and stores them in the inbox. Kept apart
 * from the API so a webhook storm cannot starve it.
 */
export function buildWebhooksServer(config: Config): FastifyInstance {
  return buildServer("webhooks", config);
}
