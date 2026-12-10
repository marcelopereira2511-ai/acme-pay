import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { PROVIDER_DISPUTE_STATUSES } from "../payments/provider.ts";
import {
  problem,
  remember,
  representDispute,
  type SimulatedDispute,
  type SimulatorState,
} from "./state.ts";

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const ID_BYTES = 12;
const MS_PER_SECOND = 1000;
const EVIDENCE_WINDOW_SECONDS = 14 * 24 * 60 * 60;
// The statuses at which a dispute is over, and that Stripe announces as `closed`.
const CLOSED = ["warning_closed", "won", "lost", "charge_refunded"];

const openSchema = z.strictObject({
  amount: z.number().int().min(1).optional(),
  status: z.enum(PROVIDER_DISPUTE_STATUSES).default("needs_response"),
  reason: z
    .string()
    .regex(/^[a-z_]{1,50}$/)
    .default("fraudulent"),
});
const statusSchema = z.strictObject({ status: z.enum(PROVIDER_DISPUTE_STATUSES) });

/** Stripe's Disputes API, under /v1: retrieve. */
export function registerDisputeApi(api: FastifyInstance, state: SimulatorState): void {
  api.get<{ Params: { id: string } }>("/disputes/:id", async (request, reply) => {
    const dispute = state.disputes.get(request.params.id);
    if (dispute === undefined) {
      return problem(reply, HTTP_NOT_FOUND, "invalid_request_error", "No such dispute");
    }
    return representDispute(dispute);
  });
}

/** Routes that do not exist at Stripe: they play the customer's bank. */
export function registerDisputeSimulation(app: FastifyInstance, state: SimulatorState): void {
  // The customer's bank disputes a payment that was paid.
  app.post<{ Params: { id: string } }>("/simulate/payments/:id/dispute", async (request, reply) => {
    const session = state.sessions.get(request.params.id);
    const body = openSchema.safeParse(request.body ?? {});
    if (session === undefined) {
      return problem(reply, HTTP_NOT_FOUND, "invalid_request_error", "No such session");
    }
    if (!body.success) {
      return problem(reply, HTTP_BAD_REQUEST, "invalid_request_error", "Invalid dispute");
    }
    if (session.status !== "paid" || session.paymentIntent === null) {
      return problem(reply, HTTP_CONFLICT, "invalid_request_error", "Session is not paid");
    }
    const now = Math.floor(Date.now() / MS_PER_SECOND);
    const dispute: SimulatedDispute = {
      id: `du_${randomBytes(ID_BYTES).toString("hex")}`,
      paymentIntent: session.paymentIntent,
      amount: body.data.amount ?? session.amountTotal,
      currency: session.currency,
      reason: body.data.reason,
      created: now,
      dueBy: now + EVIDENCE_WINDOW_SECONDS,
      status: body.data.status,
    };
    remember(state.disputes, dispute.id, dispute);
    await state.emitter.emit("charge.dispute.created", representDispute(dispute));
    return { id: dispute.id, status: dispute.status };
  });

  // What later became of a dispute.
  app.post<{ Params: { id: string } }>("/simulate/disputes/:id/status", async (request, reply) => {
    const dispute = state.disputes.get(request.params.id);
    const body = statusSchema.safeParse(request.body);
    if (dispute === undefined) {
      return problem(reply, HTTP_NOT_FOUND, "invalid_request_error", "No such dispute");
    }
    if (!body.success) {
      return problem(reply, HTTP_BAD_REQUEST, "invalid_request_error", "Invalid status");
    }
    dispute.status = body.data.status;
    await state.emitter.emit(
      CLOSED.includes(dispute.status) ? "charge.dispute.closed" : "charge.dispute.updated",
      representDispute(dispute),
    );
    return { id: dispute.id, status: dispute.status };
  });
}
