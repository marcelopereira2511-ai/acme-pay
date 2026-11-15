import type { FastifyInstance } from "fastify";
import type { Config } from "../shared/config.ts";
import { buildServer } from "../shared/server.ts";

/**
 * Publishes the outbox, processes the inbox and reconciles. Work is triggered
 * over HTTP (Pub/Sub push, Cloud Scheduler) because Cloud Run scales to zero
 * and a polling loop would not run.
 */
export function buildWorkerServer(config: Config): FastifyInstance {
  return buildServer("worker", config);
}
