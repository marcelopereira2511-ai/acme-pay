import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { PROVIDER_STATUSES, type ProviderStatus } from "../payments/state.ts";
import type { Config } from "../shared/config.ts";
import { buildServer } from "../shared/server.ts";

const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVICE_UNAVAILABLE = 503;
const ID_BYTES = 12;
const MAX_FAULTS = 100;
// Oldest sessions are dropped beyond this; the simulator is not a datastore.
const MAX_SESSIONS = 10_000;

interface SimulatedSession {
  readonly id: string;
  readonly amountTotal: number;
  readonly currency: string;
  readonly clientReferenceId: string | null;
  readonly created: number;
  /** Where the payment stands, in this system's words. */
  status: ProviderStatus;
}

// Stripe takes form-encoded bodies with bracketed keys for nested fields.
const createSchema = z.object({
  mode: z.literal("payment"),
  "line_items[0][price_data][currency]": z.literal("eur"),
  "line_items[0][price_data][unit_amount]": z.coerce.number().int().min(1),
  "line_items[0][price_data][product_data][name]": z.string().min(1),
  "line_items[0][quantity]": z.coerce.number().int().min(1),
  success_url: z.url(),
  cancel_url: z.url(),
  client_reference_id: z.string().optional(),
});

const statusSchema = z.strictObject({ status: z.enum(PROVIDER_STATUSES) });
const faultsSchema = z.strictObject({
  fail_next_requests: z.number().int().min(0).max(MAX_FAULTS),
});

function problem(reply: FastifyReply, status: number, type: string, message: string): FastifyReply {
  return reply.code(status).send({ error: { type, message } });
}

/** The two fields Stripe uses to say where a Checkout Session's payment stands. */
function sessionFields(status: ProviderStatus): { status: string; payment_status: string } {
  switch (status) {
    case "open":
      return { status: "open", payment_status: "unpaid" };
    case "pending":
      return { status: "complete", payment_status: "unpaid" };
    case "paid":
      return { status: "complete", payment_status: "paid" };
    case "expired":
      return { status: "expired", payment_status: "unpaid" };
  }
}

/**
 * A stand-in for Stripe's Checkout Sessions API, for local development and
 * tests. It keeps sessions in memory and answers in Stripe's shape, so the
 * real client code, built on Stripe's own SDK, runs against it unchanged.
 *
 * The /simulate routes do not exist at Stripe: they play the part of the
 * customer on the payment page and of an outage. Webhooks arrive in phase 3.
 */
export function buildSimulatorServer(config: Config): FastifyInstance {
  const app = buildServer("provider-simulator", config);
  const sessions = new Map<string, SimulatedSession>();
  const idByIdempotencyKey = new Map<string, string>();
  let failuresLeft = 0;

  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(String(body))));
    },
  );

  function represent(request: FastifyRequest, session: SimulatedSession): unknown {
    const isPayable = session.status === "open";
    return {
      id: session.id,
      object: "checkout.session",
      livemode: false,
      mode: "payment",
      ...sessionFields(session.status),
      amount_total: session.amountTotal,
      currency: session.currency,
      client_reference_id: session.clientReferenceId,
      metadata: { payment_id: session.clientReferenceId },
      payment_intent: null,
      created: session.created,
      url: isPayable ? `${request.protocol}://${request.host}/checkout/${session.id}` : null,
    };
  }

  app.register(
    async (api) => {
      api.addHook("onRequest", async (request, reply) => {
        if (!/^Bearer (sk|rk)_test_/.test(request.headers.authorization ?? "")) {
          return problem(reply, HTTP_UNAUTHORIZED, "invalid_request_error", "Invalid API Key");
        }
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          return problem(reply, HTTP_SERVICE_UNAVAILABLE, "api_error", "Service unavailable");
        }
        return undefined;
      });

      api.post("/checkout/sessions", async (request, reply) => {
        const body = createSchema.safeParse(request.body);
        if (!body.success) {
          return problem(reply, HTTP_BAD_REQUEST, "invalid_request_error", "Invalid parameters");
        }
        // Like Stripe: the same Idempotency-Key returns the session made the first time.
        const key = request.headers["idempotency-key"];
        const existingId = typeof key === "string" ? idByIdempotencyKey.get(key) : undefined;
        const existing = existingId === undefined ? undefined : sessions.get(existingId);
        if (existing !== undefined) {
          return represent(request, existing);
        }

        const session: SimulatedSession = {
          id: `cs_test_${randomBytes(ID_BYTES).toString("hex")}`,
          amountTotal:
            body.data["line_items[0][price_data][unit_amount]"] *
            body.data["line_items[0][quantity]"],
          currency: body.data["line_items[0][price_data][currency]"],
          clientReferenceId: body.data.client_reference_id ?? null,
          created: Math.floor(Date.now() / 1000),
          status: "open",
        };
        if (sessions.size >= MAX_SESSIONS) {
          const oldest = sessions.keys().next().value;
          if (oldest !== undefined) {
            sessions.delete(oldest);
          }
        }
        if (idByIdempotencyKey.size >= MAX_SESSIONS) {
          const oldest = idByIdempotencyKey.keys().next().value;
          if (oldest !== undefined) {
            idByIdempotencyKey.delete(oldest);
          }
        }
        sessions.set(session.id, session);
        if (typeof key === "string") {
          idByIdempotencyKey.set(key, session.id);
        }
        return represent(request, session);
      });

      api.get<{ Params: { id: string } }>("/checkout/sessions/:id", async (request, reply) => {
        const session = sessions.get(request.params.id);
        if (session === undefined) {
          return problem(reply, HTTP_NOT_FOUND, "invalid_request_error", "No such session");
        }
        return represent(request, session);
      });
    },
    { prefix: "/v1" },
  );

  // The /simulate routes take the same key as the API: nothing on this
  // service is reachable without it.
  app.addHook("onRequest", async (request, reply) => {
    const isGuarded = request.url.startsWith("/simulate/");
    if (isGuarded && !/^Bearer (sk|rk)_test_/.test(request.headers.authorization ?? "")) {
      return problem(reply, HTTP_UNAUTHORIZED, "invalid_request_error", "Invalid API Key");
    }
    return undefined;
  });

  // The customer's part: what they did on the payment page.
  app.post<{ Params: { id: string } }>("/simulate/payments/:id/status", async (request, reply) => {
    const session = sessions.get(request.params.id);
    const body = statusSchema.safeParse(request.body);
    if (session === undefined) {
      return problem(reply, HTTP_NOT_FOUND, "invalid_request_error", "No such session");
    }
    if (!body.success) {
      return problem(reply, HTTP_BAD_REQUEST, "invalid_request_error", "Invalid status");
    }
    session.status = body.data.status;
    return { id: session.id, status: session.status };
  });

  // An outage: the next N calls to the API answer 503.
  app.post("/simulate/faults", async (request, reply) => {
    const body = faultsSchema.safeParse(request.body);
    if (!body.success) {
      return problem(reply, HTTP_BAD_REQUEST, "invalid_request_error", "Invalid fault");
    }
    failuresLeft = body.data.fail_next_requests;
    return { fail_next_requests: failuresLeft };
  });

  app.get("/simulate/payments", async () => ({ count: sessions.size }));

  return app;
}
