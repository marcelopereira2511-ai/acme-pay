import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { assertRecentSecondFactor } from "../../auth/step-up.ts";
import { MAX_AMOUNT_MINOR } from "../../payments/money.ts";
import {
  ProviderRejectedError,
  ProviderUnavailableError,
  REFUND_REASONS,
} from "../../payments/provider.ts";
import { findPayment } from "../../payments/records.ts";
import { beginRefund, finishRefund, type RefundOutcome } from "../../refunds/create.ts";
import { refundsOf, toRefundResponse } from "../../refunds/records.ts";
import { HttpError, notFound } from "../../shared/errors.ts";
import { parseInput } from "../../shared/validation.ts";
import { withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";
import { idempotencyKey } from "../idempotency.ts";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVICE_UNAVAILABLE = 503;

const paramsSchema = z.strictObject({ paymentId: z.uuid() });

// Strict: `merchant_id`, `status` or any other extra field is an error.
const createSchema = z.strictObject({
  amount_minor: z.number().int().min(1).max(MAX_AMOUNT_MINOR),
  reason: z.enum(REFUND_REASONS).optional(),
});

export function registerRefundRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  // Moves money back to a customer: owners and admins only, and only with a
  // second factor verified in the last few minutes.
  app.post("/payments/:paymentId/refunds", async (request, reply) => {
    const params = parseInput(paramsSchema, request.params);
    const key = idempotencyKey(request);
    const input = parseInput(createSchema, request.body);

    // Transaction 1: write the refund locally and reserve its amount.
    const begun = await withMerchantContext(deps.pool, request, "refunds:write", (context) => {
      assertRecentSecondFactor(context.identity, deps.now(), deps.stepUpMaxAgeSeconds);
      return beginRefund(
        context.client,
        {
          merchantId: context.merchantId,
          userId: context.identity.userId,
          traceId: context.traceId,
        },
        key,
        params.paymentId,
        input,
      );
    });
    if (begun.kind === "replay") {
      return reply.code(HTTP_OK).send({ data: toRefundResponse(begun.refund) });
    }

    // Between the two transactions: the provider call, with no database
    // connection held. The refund's own id is the provider's idempotency key,
    // so asking twice never refunds twice.
    const { refund, providerPaymentId } = begun;
    let outcome: RefundOutcome;
    try {
      const accepted = await deps.provider.createRefund({
        idempotencyKey: `refund:${refund.id}`,
        providerPaymentId,
        amountMinor: refund.amount_minor,
        reason: refund.reason ?? undefined,
        refundId: refund.id,
        paymentId: refund.payment_id,
      });
      outcome = { kind: "accepted", refund: accepted };
    } catch (error) {
      if (error instanceof ProviderRejectedError) {
        outcome = { kind: "rejected" };
      } else if (error instanceof ProviderUnavailableError) {
        outcome = { kind: "unavailable" };
      } else {
        throw error;
      }
      request.log.warn(
        { refund_id: refund.id, outcome: outcome.kind },
        "provider did not create the refund",
      );
    }

    // Transaction 2: record what the provider said.
    const current = await withMerchantContext(deps.pool, request, "refunds:write", (context) =>
      finishRefund(context.client, refund.id, outcome),
    );
    if (current.status === "created") {
      throw new HttpError(
        HTTP_SERVICE_UNAVAILABLE,
        "provider_unavailable",
        "The payment provider is not answering; retry with the same Idempotency-Key",
      );
    }
    if (current.status === "failed") {
      throw new HttpError(
        HTTP_UNPROCESSABLE,
        "provider_rejected",
        "The payment provider refused this refund",
      );
    }
    return reply.code(HTTP_CREATED).send({ data: toRefundResponse(current) });
  });

  // A payment's refunds are bounded by its amount, so the list is not paged.
  app.get("/payments/:paymentId/refunds", async (request) => {
    const params = parseInput(paramsSchema, request.params);
    return withMerchantContext(deps.pool, request, "payments:read", async (context) => {
      const payment = await findPayment(context.client, params.paymentId);
      if (payment === undefined) {
        throw notFound();
      }
      const refunds = await refundsOf(context.client, payment.id);
      return { data: refunds.map(toRefundResponse) };
    });
  });
}
