import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { CURRENCIES } from "../payments/money.ts";
import { PROVIDER_STATUSES, type ProviderStatus } from "../payments/state.ts";
import type { Config } from "../shared/config.ts";
import { buildServer } from "../shared/server.ts";

const HTTP_CREATED = 201;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVICE_UNAVAILABLE = 503;
const ID_BYTES = 9;
const MAX_FAULTS = 100;

interface SimulatedPayment {
  readonly id: string;
  readonly amount: { currency: string; value: string };
  readonly description: string;
  readonly metadata: unknown;
  readonly createdAt: string;
  status: ProviderStatus;
}

const createSchema = z.object({
  amount: z.object({ currency: z.enum(CURRENCIES), value: z.string().regex(/^\d+\.\d{2}$/) }),
  description: z.string().min(1),
  redirectUrl: z.url(),
  webhookUrl: z.url().optional(),
  metadata: z.unknown().optional(),
});

const statusSchema = z.strictObject({ status: z.enum(PROVIDER_STATUSES) });
const faultsSchema = z.strictObject({
  fail_next_requests: z.number().int().min(0).max(MAX_FAULTS),
});

function problem(reply: FastifyReply, status: number, title: string): FastifyReply {
  return reply.code(status).send({ status, title });
}

/**
 * A stand-in for the Mollie Payments API, for local development and tests.
 * It keeps payments in memory and answers in Mollie's shape, so the real
 * client code runs against it unchanged.
 *
 * The /simulate routes do not exist at Mollie: they play the part of the
 * customer on the checkout page and of an outage. Out-of-order and duplicated
 * webhooks arrive in phase 3.
 */
export function buildSimulatorServer(config: Config): FastifyInstance {
  const app = buildServer("provider-simulator", config);
  const payments = new Map<string, SimulatedPayment>();
  const idByIdempotencyKey = new Map<string, string>();
  let failuresLeft = 0;

  function represent(request: FastifyRequest, payment: SimulatedPayment): unknown {
    const base = `${request.protocol}://${request.host}`;
    const isPayable = payment.status === "open";
    return {
      resource: "payment",
      id: payment.id,
      mode: "test",
      status: payment.status,
      amount: payment.amount,
      description: payment.description,
      metadata: payment.metadata,
      createdAt: payment.createdAt,
      _links: {
        self: { href: `${base}/v2/payments/${payment.id}`, type: "application/hal+json" },
        ...(isPayable
          ? { checkout: { href: `${base}/checkout/${payment.id}`, type: "text/html" } }
          : {}),
      },
    };
  }

  app.register(
    async (api) => {
      api.addHook("onRequest", async (request, reply) => {
        if (!/^Bearer test_/.test(request.headers.authorization ?? "")) {
          return problem(reply, HTTP_UNAUTHORIZED, "Unauthorized Request");
        }
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          return problem(reply, HTTP_SERVICE_UNAVAILABLE, "Service Unavailable");
        }
        return undefined;
      });

      api.post("/payments", async (request, reply) => {
        const body = createSchema.safeParse(request.body);
        if (!body.success) {
          return problem(reply, HTTP_UNPROCESSABLE, "Unprocessable Entity");
        }
        // Like Mollie: the same Idempotency-Key returns the payment made the first time.
        const key = request.headers["idempotency-key"];
        const existingId = typeof key === "string" ? idByIdempotencyKey.get(key) : undefined;
        const existing = existingId === undefined ? undefined : payments.get(existingId);
        if (existing !== undefined) {
          return reply.code(HTTP_CREATED).send(represent(request, existing));
        }

        const payment: SimulatedPayment = {
          id: `tr_${randomBytes(ID_BYTES).toString("hex")}`,
          amount: body.data.amount,
          description: body.data.description,
          metadata: body.data.metadata ?? null,
          createdAt: new Date().toISOString(),
          status: "open",
        };
        payments.set(payment.id, payment);
        if (typeof key === "string") {
          idByIdempotencyKey.set(key, payment.id);
        }
        return reply.code(HTTP_CREATED).send(represent(request, payment));
      });

      api.get<{ Params: { id: string } }>("/payments/:id", async (request, reply) => {
        const payment = payments.get(request.params.id);
        if (payment === undefined) {
          return problem(reply, HTTP_NOT_FOUND, "Not Found");
        }
        return represent(request, payment);
      });
    },
    { prefix: "/v2" },
  );

  // The customer's part: what they did on the checkout page.
  app.post<{ Params: { id: string } }>("/simulate/payments/:id/status", async (request, reply) => {
    const payment = payments.get(request.params.id);
    const body = statusSchema.safeParse(request.body);
    if (payment === undefined) {
      return problem(reply, HTTP_NOT_FOUND, "Not Found");
    }
    if (!body.success) {
      return problem(reply, HTTP_UNPROCESSABLE, "Unprocessable Entity");
    }
    payment.status = body.data.status;
    return { id: payment.id, status: payment.status };
  });

  // An outage: the next N calls to the API answer 503.
  app.post("/simulate/faults", async (request, reply) => {
    const body = faultsSchema.safeParse(request.body);
    if (!body.success) {
      return problem(reply, HTTP_UNPROCESSABLE, "Unprocessable Entity");
    }
    failuresLeft = body.data.fail_next_requests;
    return { fail_next_requests: failuresLeft };
  });

  app.get("/simulate/payments", async () => ({ count: payments.size }));

  return app;
}
