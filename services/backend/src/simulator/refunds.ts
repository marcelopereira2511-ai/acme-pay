import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { PROVIDER_REFUND_STATUSES, REFUND_REASONS } from "../payments/provider.ts";
import {
  problem,
  remember,
  representRefund,
  type SimulatedRefund,
  type SimulatorState,
} from "./state.ts";

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const ID_BYTES = 12;
const MS_PER_SECOND = 1000;
const METADATA_KEY = /^metadata\[([a-z_]{1,40})\]$/;

// Stripe takes form-encoded bodies with bracketed keys for nested fields.
const createSchema = z.looseObject({
  payment_intent: z.string().min(1),
  amount: z.coerce.number().int().min(1),
  reason: z.enum(REFUND_REASONS).optional(),
});

const listQuerySchema = z.looseObject({ payment_intent: z.string().min(1) });
const statusSchema = z.strictObject({ status: z.enum(PROVIDER_REFUND_STATUSES) });

function metadataOf(body: Readonly<Record<string, unknown>>): Record<string, string> {
  const metadata: Record<string, string> = {};
  for (const [key, value] of Object.entries(body)) {
    const name = METADATA_KEY.exec(key)?.[1];
    if (name !== undefined && typeof value === "string") {
      metadata[name] = value;
    }
  }
  return metadata;
}

/** Stripe's Refunds API, under /v1: create, retrieve, list by payment intent. */
export function registerRefundApi(api: FastifyInstance, state: SimulatorState): void {
  const idByIdempotencyKey = new Map<string, string>();

  api.post("/refunds", async (request, reply) => {
    const body = createSchema.safeParse(request.body);
    if (!body.success) {
      return problem(reply, HTTP_BAD_REQUEST, "invalid_request_error", "Invalid parameters", {
        param: "amount",
      });
    }
    // Like Stripe: the same Idempotency-Key returns the refund made the first time.
    const key = request.headers["idempotency-key"];
    const existingId = typeof key === "string" ? idByIdempotencyKey.get(key) : undefined;
    const existing = existingId === undefined ? undefined : state.refunds.get(existingId);
    if (existing !== undefined) {
      return representRefund(existing);
    }

    const session = [...state.sessions.values()].find(
      (candidate) => candidate.paymentIntent === body.data.payment_intent,
    );
    if (session === undefined) {
      return problem(reply, HTTP_NOT_FOUND, "invalid_request_error", "No such payment_intent", {
        param: "payment_intent",
      });
    }
    if (session.status !== "paid") {
      return problem(reply, HTTP_BAD_REQUEST, "invalid_request_error", "Nothing was charged", {
        code: "charge_not_refundable",
      });
    }
    const alreadyRefunded = [...state.refunds.values()]
      .filter((refund) => refund.paymentIntent === session.paymentIntent)
      .filter((refund) => refund.status !== "failed")
      .reduce((total, refund) => total + refund.amount, 0);
    if (alreadyRefunded + body.data.amount > session.amountTotal) {
      return problem(
        reply,
        HTTP_BAD_REQUEST,
        "invalid_request_error",
        "Refund amount is greater than the unrefunded amount",
        { code: "charge_already_refunded", param: "amount" },
      );
    }

    const refund: SimulatedRefund = {
      id: `re_${randomBytes(ID_BYTES).toString("hex")}`,
      paymentIntent: body.data.payment_intent,
      amount: body.data.amount,
      currency: session.currency,
      metadata: metadataOf(body.data),
      created: Math.floor(Date.now() / MS_PER_SECOND),
      status: state.nextRefundStatus,
    };
    remember(state.refunds, refund.id, refund);
    if (typeof key === "string") {
      remember(idByIdempotencyKey, key, refund.id);
    }
    await state.emitter.emit("refund.created", representRefund(refund));
    return representRefund(refund);
  });

  api.get<{ Params: { id: string } }>("/refunds/:id", async (request, reply) => {
    const refund = state.refunds.get(request.params.id);
    if (refund === undefined) {
      return problem(reply, HTTP_NOT_FOUND, "invalid_request_error", "No such refund");
    }
    return representRefund(refund);
  });

  api.get("/refunds", async (request, reply) => {
    const query = listQuerySchema.safeParse(request.query);
    if (!query.success) {
      return problem(reply, HTTP_BAD_REQUEST, "invalid_request_error", "Invalid parameters");
    }
    const data = [...state.refunds.values()]
      .filter((refund) => refund.paymentIntent === query.data.payment_intent)
      .map(representRefund);
    return { object: "list", url: "/v1/refunds", has_more: false, data };
  });
}

/** Routes that do not exist at Stripe: they decide how refunds turn out. */
export function registerRefundSimulation(app: FastifyInstance, state: SimulatorState): void {
  // The status refunds are created with from now on: a refund that settles at
  // once, one that stays pending, or one the bank turns down.
  app.post("/simulate/refunds/next", async (request, reply) => {
    const body = statusSchema.safeParse(request.body);
    if (!body.success) {
      return problem(reply, HTTP_BAD_REQUEST, "invalid_request_error", "Invalid status");
    }
    state.nextRefundStatus = body.data.status;
    return { status: state.nextRefundStatus };
  });

  // What later became of a pending refund.
  app.post<{ Params: { id: string } }>("/simulate/refunds/:id/status", async (request, reply) => {
    const refund = state.refunds.get(request.params.id);
    const body = statusSchema.safeParse(request.body);
    if (refund === undefined) {
      return problem(reply, HTTP_NOT_FOUND, "invalid_request_error", "No such refund");
    }
    if (!body.success) {
      return problem(reply, HTTP_BAD_REQUEST, "invalid_request_error", "Invalid status");
    }
    refund.status = body.data.status;
    await state.emitter.emit(
      refund.status === "failed" ? "refund.failed" : "refund.updated",
      representRefund(refund),
    );
    return { id: refund.id, status: refund.status };
  });

  app.get("/simulate/refunds", async () => ({ count: state.refunds.size }));
}
