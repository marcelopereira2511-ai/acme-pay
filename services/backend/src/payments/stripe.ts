import Stripe from "stripe";
import {
  type CreateProviderPayment,
  type CreateProviderRefund,
  type PaymentProvider,
  type ProviderDispute,
  type ProviderPayment,
  type ProviderRefund,
  ProviderRejectedError,
  ProviderUnavailableError,
} from "./provider.ts";
import {
  DISPUTE_ID,
  disputeToProviderDispute,
  REFUND_ID,
  readDispute,
  readRefund,
  readSession,
  refundToProviderRefund,
  sessionToPayment,
  TEST_SESSION_ID,
} from "./stripe-shapes.ts";

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const DEFAULT_HTTPS_PORT = 443;
const DEFAULT_HTTP_PORT = 80;
// Stripe's minimum. An orphaned session (ours failed, theirs created) lapses.
const SESSION_LIFETIME_SECONDS = 30 * 60;
// Stripe's maximum page. A payment with more refunds than this is not expected.
const REFUND_PAGE_SIZE = 100;

export interface StripeOptions {
  /** A test-mode key. Live keys are refused when the configuration is loaded. */
  readonly secretKey: string;
  /** Unset for Stripe itself; the simulator's address in local development and tests. */
  readonly baseUrl: string | undefined;
  readonly timeoutMs: number;
  /** Retries done by the SDK on connection errors, conflicts and server errors. */
  readonly maxRetries: number;
  /** Replaces the network in tests. */
  readonly fetch?: typeof fetch;
}

function toProviderPayment(body: unknown, checkoutProtocols: readonly string[]): ProviderPayment {
  const session = readSession(body);
  if (session === undefined) {
    // Never trust the shape of an external response.
    throw new ProviderUnavailableError("provider returned a session in an unexpected shape", false);
  }
  const payment = sessionToPayment(session);
  // The checkout address is shown to users as a link. A javascript: or data:
  // address there would run in the dashboard, so only web addresses pass.
  if (
    payment.checkoutUrl !== undefined &&
    !checkoutProtocols.includes(new URL(payment.checkoutUrl).protocol)
  ) {
    throw new ProviderUnavailableError("provider returned an unsafe checkout address", false);
  }
  return payment;
}

function toProviderRefund(body: unknown): ProviderRefund {
  const refund = readRefund(body);
  if (refund === undefined) {
    throw new ProviderUnavailableError("provider returned a refund in an unexpected shape", false);
  }
  return refundToProviderRefund(refund);
}

// Error codes that say the provider looked at this payment or this refund and
// said no, as opposed to a problem with the account or the configuration.
const PAYMENT_REFUSAL_CODES = ["amount_"];
const REFUND_REFUSAL_CODES = ["amount_", "charge_", "refund_"];

/**
 * Sorts a failure into "the provider refused this payment" (final) and
 * everything else (the payment may still be created by trying again).
 *
 * A wrong API key, a rate limit or an outage must never be recorded as a
 * refusal: the payment would be marked failed for good.
 */
function toProviderError(
  error: unknown,
  refusedStatuses: readonly number[],
  refusalCodes: readonly string[] = PAYMENT_REFUSAL_CODES,
): Error {
  if (error instanceof ProviderUnavailableError || error instanceof ProviderRejectedError) {
    return error;
  }
  if (!(error instanceof Stripe.errors.StripeError)) {
    return new ProviderUnavailableError("provider did not answer", false);
  }
  const status = error.statusCode;
  // Final only when the provider points at the request itself: a named
  // parameter or an amount outside its bounds. An account or configuration
  // problem (equally a 400) must not mark the payment failed for good.
  const code = error.code ?? "";
  const blamesTheRequest =
    error.param !== undefined || refusalCodes.some((prefix) => code.startsWith(prefix));
  const isRefusal =
    error instanceof Stripe.errors.StripeInvalidRequestError &&
    status !== undefined &&
    refusedStatuses.includes(status) &&
    (status !== HTTP_BAD_REQUEST || blamesTheRequest);
  if (isRefusal) {
    return new ProviderRejectedError(`provider answered ${status}`);
  }
  // Stripe stores the response of a request that started executing, server
  // errors included, and replays it for the same idempotency key. Only when a
  // replay is confirmed (the idempotent-replayed header) is it certain that
  // the same key can never succeed and the next attempt needs a new one. A
  // plain 5xx may be a gateway error Stripe never stored, and bumping the key
  // then could create a second payable session.
  const isConfirmedStoredFailure =
    status !== undefined &&
    status >= HTTP_SERVER_ERROR &&
    error.headers?.["idempotent-replayed"] === "true";
  return new ProviderUnavailableError(
    status === undefined ? "provider did not answer" : `provider answered ${status}`,
    isConfirmedStoredFailure,
  );
}

function clientFor(options: StripeOptions): Stripe {
  const target = options.baseUrl === undefined ? undefined : new URL(options.baseUrl);
  const isPlainHttp = target?.protocol === "http:";
  return new Stripe(options.secretKey, {
    timeout: options.timeoutMs,
    maxNetworkRetries: options.maxRetries,
    // The SDK reports request timings to Stripe by default.
    telemetry: false,
    ...(target === undefined
      ? {}
      : {
          host: target.hostname,
          port: target.port || (isPlainHttp ? DEFAULT_HTTP_PORT : DEFAULT_HTTPS_PORT),
          protocol: isPlainHttp ? ("http" as const) : ("https" as const),
        }),
    ...(options.fetch === undefined
      ? {}
      : { httpClient: Stripe.createFetchHttpClient(options.fetch) }),
  });
}

/**
 * Payments through Stripe Checkout: Stripe hosts the payment page, so no card
 * data ever reaches this system. Built on Stripe's official SDK, which owns
 * the HTTP details, the retries with backoff and the request signing.
 */
export function createStripeProvider(options: StripeOptions): PaymentProvider {
  const client = clientFor(options);
  // Plain http is accepted only when the provider itself is reached over
  // plain http, which is the local simulator.
  const checkoutProtocols = options.baseUrl?.startsWith("http://")
    ? ["http:", "https:"]
    : ["https:"];

  /** Refunds are made against the payment intent a paid session points at. */
  async function paymentIntentOf(providerPaymentId: string): Promise<string | undefined> {
    if (!TEST_SESSION_ID.test(providerPaymentId)) {
      throw new ProviderRejectedError("not a test-mode session id");
    }
    const session = readSession(await client.checkout.sessions.retrieve(providerPaymentId));
    if (session === undefined) {
      throw new ProviderUnavailableError(
        "provider returned a session in an unexpected shape",
        false,
      );
    }
    return session.payment_intent ?? undefined;
  }

  return {
    async createPayment(input: CreateProviderPayment): Promise<ProviderPayment> {
      try {
        const session = await client.checkout.sessions.create(
          {
            mode: "payment",
            line_items: [
              {
                quantity: 1,
                price_data: {
                  currency: input.currency.toLowerCase(),
                  unit_amount: input.amountMinor,
                  product_data: { name: input.description },
                },
              },
            ],
            success_url: input.redirectUrl,
            cancel_url: input.redirectUrl,
            // Our payment id, stored with the provider so the two records can be matched.
            client_reference_id: input.paymentId,
            metadata: { payment_id: input.paymentId },
            expires_at: Math.floor(Date.now() / 1000) + SESSION_LIFETIME_SECONDS,
          },
          { idempotencyKey: input.idempotencyKey },
        );
        return toProviderPayment(session, checkoutProtocols);
      } catch (error) {
        throw toProviderError(error, [HTTP_BAD_REQUEST]);
      }
    },

    async getPayment(providerPaymentId: string): Promise<ProviderPayment> {
      if (!TEST_SESSION_ID.test(providerPaymentId)) {
        throw new ProviderRejectedError("not a test-mode session id");
      }
      try {
        const session = await client.checkout.sessions.retrieve(providerPaymentId);
        return toProviderPayment(session, checkoutProtocols);
      } catch (error) {
        throw toProviderError(error, [HTTP_BAD_REQUEST, HTTP_NOT_FOUND]);
      }
    },

    async createRefund(input: CreateProviderRefund): Promise<ProviderRefund> {
      try {
        const paymentIntent = await paymentIntentOf(input.providerPaymentId);
        if (paymentIntent === undefined) {
          throw new ProviderRejectedError("the payment has nothing to refund");
        }
        const refund = await client.refunds.create(
          {
            payment_intent: paymentIntent,
            amount: input.amountMinor,
            ...(input.reason === undefined ? {} : { reason: input.reason }),
            // Our ids, so the refund can be found again if our record of the
            // provider's answer is lost.
            metadata: { refund_id: input.refundId, payment_id: input.paymentId },
          },
          { idempotencyKey: input.idempotencyKey },
        );
        return toProviderRefund(refund);
      } catch (error) {
        throw toProviderError(error, [HTTP_BAD_REQUEST, HTTP_NOT_FOUND], REFUND_REFUSAL_CODES);
      }
    },

    async getRefund(providerRefundId: string): Promise<ProviderRefund> {
      if (!REFUND_ID.test(providerRefundId)) {
        throw new ProviderRejectedError("not a refund id");
      }
      try {
        return toProviderRefund(await client.refunds.retrieve(providerRefundId));
      } catch (error) {
        throw toProviderError(error, [HTTP_BAD_REQUEST, HTTP_NOT_FOUND]);
      }
    },

    async getDispute(providerDisputeId: string): Promise<ProviderDispute> {
      if (!DISPUTE_ID.test(providerDisputeId)) {
        throw new ProviderRejectedError("not a dispute id");
      }
      try {
        const dispute = readDispute(await client.disputes.retrieve(providerDisputeId));
        if (dispute === undefined) {
          throw new ProviderUnavailableError(
            "provider returned a dispute in an unexpected shape",
            false,
          );
        }
        // A dispute names a payment intent; ours are checkout sessions, so the session is looked up.
        let providerPaymentId: string | undefined;
        if (dispute.payment_intent !== null && dispute.payment_intent !== undefined) {
          const sessions = await client.checkout.sessions.list({
            payment_intent: dispute.payment_intent,
            limit: 2,
          });
          providerPaymentId = sessions.data.find((session) => TEST_SESSION_ID.test(session.id))?.id;
        }
        return disputeToProviderDispute(dispute, providerPaymentId);
      } catch (error) {
        throw toProviderError(error, [HTTP_BAD_REQUEST, HTTP_NOT_FOUND]);
      }
    },

    async findRefund(
      providerPaymentId: string,
      refundId: string,
    ): Promise<ProviderRefund | undefined> {
      try {
        const paymentIntent = await paymentIntentOf(providerPaymentId);
        if (paymentIntent === undefined) {
          return undefined;
        }
        const page = await client.refunds.list({
          payment_intent: paymentIntent,
          limit: REFUND_PAGE_SIZE,
        });
        if (page.has_more) {
          // Saying "not there" on a partial list could fail a refund that exists.
          throw new ProviderUnavailableError("more refunds than one page holds", false);
        }
        const match = page.data.find((refund) => refund.metadata?.["refund_id"] === refundId);
        return match === undefined ? undefined : toProviderRefund(match);
      } catch (error) {
        throw toProviderError(error, [HTTP_BAD_REQUEST, HTTP_NOT_FOUND]);
      }
    },
  };
}
