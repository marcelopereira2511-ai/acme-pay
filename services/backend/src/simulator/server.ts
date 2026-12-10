import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { PROVIDER_STATUSES, type ProviderStatus } from "../payments/state.ts";
import type { Config } from "../shared/config.ts";
import { buildServer } from "../shared/server.ts";
import { registerDisputeApi, registerDisputeSimulation } from "./disputes.ts";
import { registerRefundApi, registerRefundSimulation } from "./refunds.ts";
import {
  problem,
  remember,
  representSession,
  type SimulatedSession,
  type SimulatorState,
  TEST_KEY,
} from "./state.ts";
import { createWebhookEmitter, type WebhookTarget } from "./webhooks.ts";

const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_SERVICE_UNAVAILABLE = 503;
const ID_BYTES = 12;
const MAX_FAULTS = 100;
const MAX_DUPLICATES = 5;
const MAX_DELAY_MS = 10_000;

export interface SimulatorOptions {
  /** Where notifications go. Unset: none are sent. */
  readonly webhook?: WebhookTarget | undefined;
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
const deliverySchema = z.strictObject({
  mode: z.enum(["immediate", "held", "dropped"]),
  duplicates: z.number().int().min(0).max(MAX_DUPLICATES).default(0),
  delay_ms: z.number().int().min(0).max(MAX_DELAY_MS).default(0),
});
const flushSchema = z.strictObject({ order: z.enum(["sent", "reversed"]).default("sent") });

/** The notification Stripe sends when a session moves from one status to another. */
function eventFor(from: ProviderStatus, to: ProviderStatus): string | undefined {
  if (to === "expired") {
    return "checkout.session.expired";
  }
  if (from === "open" && (to === "paid" || to === "pending")) {
    return "checkout.session.completed";
  }
  if (from === "pending" && to === "paid") {
    return "checkout.session.async_payment_succeeded";
  }
  return undefined;
}

/**
 * A stand-in for Stripe's Checkout Sessions and Refunds APIs, for local
 * development and tests. It keeps everything in memory and answers in
 * Stripe's shape, so the real client code, built on Stripe's own SDK, runs
 * against it unchanged. When given a webhook target it also sends signed
 * notifications, as Stripe does.
 *
 * The /simulate routes do not exist at Stripe: they play the part of the
 * customer on the payment page, of an outage, and of an unreliable network
 * between Stripe and us.
 */
export function buildSimulatorServer(
  config: Config,
  options: SimulatorOptions = {},
): FastifyInstance {
  const app = buildServer("provider-simulator", config);
  const state: SimulatorState = {
    sessions: new Map(),
    refunds: new Map(),
    disputes: new Map(),
    emitter: createWebhookEmitter(options.webhook),
    nextRefundStatus: "succeeded",
  };
  const idByIdempotencyKey = new Map<string, string>();
  let failuresLeft = 0;

  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(String(body))));
    },
  );

  app.register(
    async (api) => {
      api.addHook("onRequest", async (request, reply) => {
        if (!TEST_KEY.test(request.headers.authorization ?? "")) {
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
        const existing = existingId === undefined ? undefined : state.sessions.get(existingId);
        if (existing !== undefined) {
          return representSession(existing);
        }

        const id = `cs_test_${randomBytes(ID_BYTES).toString("hex")}`;
        const session: SimulatedSession = {
          id,
          amountTotal:
            body.data["line_items[0][price_data][unit_amount]"] *
            body.data["line_items[0][quantity]"],
          currency: body.data["line_items[0][price_data][currency]"],
          clientReferenceId: body.data.client_reference_id ?? null,
          created: Math.floor(Date.now() / 1000),
          url: `${request.protocol}://${request.host}/checkout/${id}`,
          status: "open",
          paymentIntent: null,
        };
        remember(state.sessions, session.id, session);
        if (typeof key === "string") {
          remember(idByIdempotencyKey, key, session.id);
        }
        return representSession(session);
      });

      api.get<{ Params: { id: string } }>("/checkout/sessions/:id", async (request, reply) => {
        const session = state.sessions.get(request.params.id);
        if (session === undefined) {
          return problem(reply, HTTP_NOT_FOUND, "invalid_request_error", "No such session");
        }
        return representSession(session);
      });

      // Stripe's list, filtered by payment intent: how a dispute's payment is found.
      api.get<{ Querystring: { payment_intent?: string } }>(
        "/checkout/sessions",
        async (request) => ({
          object: "list",
          url: "/v1/checkout/sessions",
          has_more: false,
          data: [...state.sessions.values()]
            .filter((session) => session.paymentIntent === request.query.payment_intent)
            .map(representSession),
        }),
      );

      registerRefundApi(api, state);
      registerDisputeApi(api, state);
    },
    { prefix: "/v1" },
  );

  // The /simulate routes take the same key as the API: nothing on this
  // service is reachable without it.
  app.addHook("onRequest", async (request, reply) => {
    const isGuarded = request.url.startsWith("/simulate/");
    if (isGuarded && !TEST_KEY.test(request.headers.authorization ?? "")) {
      return problem(reply, HTTP_UNAUTHORIZED, "invalid_request_error", "Invalid API Key");
    }
    return undefined;
  });

  // The customer's part: what they did on the payment page.
  app.post<{ Params: { id: string } }>("/simulate/payments/:id/status", async (request, reply) => {
    const session = state.sessions.get(request.params.id);
    const body = statusSchema.safeParse(request.body);
    if (session === undefined) {
      return problem(reply, HTTP_NOT_FOUND, "invalid_request_error", "No such session");
    }
    if (!body.success) {
      return problem(reply, HTTP_BAD_REQUEST, "invalid_request_error", "Invalid status");
    }
    const eventType = eventFor(session.status, body.data.status);
    session.status = body.data.status;
    if (session.status === "pending" || session.status === "paid") {
      session.paymentIntent ??= `pi_${randomBytes(ID_BYTES).toString("hex")}`;
    }
    if (eventType !== undefined) {
      await state.emitter.emit(eventType, representSession(session));
    }
    return { id: session.id, status: session.status };
  });

  // A payment that was waiting for its money and will not get it. At Stripe
  // the session itself does not change (it stays complete and unpaid): the
  // notification is the only sign, so that is all this does.
  app.post<{ Params: { id: string } }>(
    "/simulate/payments/:id/async-failure",
    async (request, reply) => {
      const session = state.sessions.get(request.params.id);
      if (session === undefined) {
        return problem(reply, HTTP_NOT_FOUND, "invalid_request_error", "No such session");
      }
      if (session.status !== "pending") {
        return problem(reply, HTTP_CONFLICT, "invalid_request_error", "Session is not pending");
      }
      await state.emitter.emit("checkout.session.async_payment_failed", representSession(session));
      return { id: session.id, status: session.status };
    },
  );

  // An outage: the next N calls to the API answer 503.
  app.post("/simulate/faults", async (request, reply) => {
    const body = faultsSchema.safeParse(request.body);
    if (!body.success) {
      return problem(reply, HTTP_BAD_REQUEST, "invalid_request_error", "Invalid fault");
    }
    failuresLeft = body.data.fail_next_requests;
    return { fail_next_requests: failuresLeft };
  });

  // An unreliable network: notifications repeated, late, or held back.
  app.post("/simulate/webhooks/delivery", async (request, reply) => {
    const body = deliverySchema.safeParse(request.body);
    if (!body.success) {
      return problem(reply, HTTP_BAD_REQUEST, "invalid_request_error", "Invalid delivery");
    }
    state.emitter.configure({
      mode: body.data.mode,
      duplicates: body.data.duplicates,
      delayMs: body.data.delay_ms,
    });
    return body.data;
  });

  // Releases the held notifications, in the order they happened or backwards.
  app.post("/simulate/webhooks/flush", async (request, reply) => {
    const body = flushSchema.safeParse(request.body ?? {});
    if (!body.success) {
      return problem(reply, HTTP_BAD_REQUEST, "invalid_request_error", "Invalid order");
    }
    return { deliveries: await state.emitter.flush(body.data.order) };
  });

  registerRefundSimulation(app, state);
  registerDisputeSimulation(app, state);

  app.get("/simulate/payments", async () => ({ count: state.sessions.size }));

  return app;
}
