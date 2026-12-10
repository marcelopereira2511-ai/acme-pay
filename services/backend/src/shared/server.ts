import { randomUUID } from "node:crypto";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import { ALERT_MESSAGES } from "./alert-messages.ts";
import type { Config } from "./config.ts";
import { errorBody, HttpError } from "./errors.ts";
import { describeError } from "./log-error.ts";

export const BODY_LIMIT_BYTES = 64 * 1024;

// A prefix no payment provider uses for its own ids.
const TRACE_ID_PREFIX = "req_";

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_INTERNAL_ERROR = 500;

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "cross-origin-resource-policy": "same-origin",
  "strict-transport-security": "max-age=31536000",
};

export type ServiceName = "api" | "webhooks" | "worker" | "provider-simulator";

/** Hop 0 is the socket peer. Trusting `hops` of them yields the address behind the last proxy. */
function trustFirstHops(hops: number): (address: string, hop: number) => boolean {
  return (_address, hop) => hop < hops;
}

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
    // Trust the first N hops and no more; with none, use the socket. Fastify's
    // numeric form is not honoured (it silently keeps the proxy's address), so
    // the rule is spelled out as a function.
    trustProxy: config.TRUST_PROXY_HOPS > 0 ? trustFirstHops(config.TRUST_PROXY_HOPS) : false,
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

  // Every response is JSON for a program, never a page for a browser: nothing
  // should be sniffed, framed, cached or leak the address it was asked at.
  // Strict-Transport-Security is sent from here and reaches the client through
  // the TLS edge; a client that sees plain http ignores it, so it is harmless
  // on a laptop.
  app.addHook("onSend", async (_request, reply) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (!reply.hasHeader(name)) {
        reply.header(name, value);
      }
    }
  });

  app.get("/healthz", async () => ({ status: "ok", service: serviceName }));

  app.setNotFoundHandler((request, reply) => {
    reply.code(HTTP_NOT_FOUND).send(errorBody("not_found", "Resource not found", request.id));
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof HttpError) {
      // Raised on purpose, with a message meant for the client, whatever the status.
      if (error.retryAfterSeconds !== undefined) {
        reply.header("retry-after", String(error.retryAfterSeconds));
      }
      reply.code(error.statusCode).send(errorBody(error.code, error.message, request.id));
      return;
    }
    const status = clientErrorStatus(error);
    if (status === undefined) {
      request.log.error({ error: describeError(error) }, ALERT_MESSAGES.unhandledError);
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
