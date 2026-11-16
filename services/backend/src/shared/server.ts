import { randomUUID } from "node:crypto";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import type { Config } from "./config.ts";
import { errorBody, HttpError } from "./errors.ts";

export const BODY_LIMIT_BYTES = 64 * 1024;

// Not "tr_": that prefix belongs to Mollie payment ids.
const TRACE_ID_PREFIX = "req_";

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_INTERNAL_ERROR = 500;

export type ServiceName = "api" | "webhooks" | "worker" | "provider-simulator";

function clientErrorStatus(error: FastifyError): number | undefined {
  const status = error.statusCode;
  if (status === undefined || status < HTTP_BAD_REQUEST || status >= HTTP_INTERNAL_ERROR) {
    return undefined;
  }
  return status;
}

/**
 * The HTTP base shared by the three backend entrypoints: health check, body
 * limit, trace ids and the single error format. Each service adds its routes
 * on top of it.
 */
export function buildServer(serviceName: ServiceName, config: Config): FastifyInstance {
  const app = Fastify({
    bodyLimit: BODY_LIMIT_BYTES,
    genReqId: () => `${TRACE_ID_PREFIX}${randomUUID()}`,
    logger:
      config.NODE_ENV === "test"
        ? false
        : {
            level: config.LOG_LEVEL,
            base: { service: serviceName },
            // Logs carry no headers, bodies, query strings or client IPs.
            serializers: {
              req: (request) => ({ method: request.method, path: request.url.split("?")[0] }),
            },
          },
  });

  app.get("/healthz", async () => ({ status: "ok", service: serviceName }));

  app.setNotFoundHandler((request, reply) => {
    reply.code(HTTP_NOT_FOUND).send(errorBody("not_found", "Resource not found", request.id));
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof HttpError) {
      // Raised on purpose, with a message meant for the client, whatever the status.
      reply.code(error.statusCode).send(errorBody(error.code, error.message, request.id));
      return;
    }
    const status = clientErrorStatus(error);
    if (status === undefined) {
      request.log.error({ err: error }, "unhandled error");
      reply
        .code(HTTP_INTERNAL_ERROR)
        .send(errorBody("internal_error", "Internal server error", request.id));
      return;
    }
    const code = (error.code ?? "bad_request").toLowerCase();
    reply.code(status).send(errorBody(code, error.message, request.id));
  });

  return app;
}
