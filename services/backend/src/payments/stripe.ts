import Stripe from "stripe";
import { z } from "zod";
import type { Currency } from "./money.ts";
import {
  type CreateProviderPayment,
  type PaymentProvider,
  type ProviderPayment,
  ProviderRejectedError,
  ProviderUnavailableError,
} from "./provider.ts";
import type { ProviderStatus } from "./state.ts";

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const DEFAULT_HTTPS_PORT = 443;
const DEFAULT_HTTP_PORT = 80;
// Stripe's minimum. An orphaned session (ours failed, theirs created) lapses.
const SESSION_LIFETIME_SECONDS = 30 * 60;

// Checkout Session ids of test mode. Checked before an id is ever sent back to
// the provider, and a second barrier against live mode.
const TEST_SESSION_ID = /^cs_test_[A-Za-z0-9]+$/;

// Only the fields this system acts on. Unknown fields are ignored on purpose:
// the provider may add some at any time.
const sessionSchema = z.object({
  id: z.string().regex(TEST_SESSION_ID),
  // A session from live mode is refused whatever else it says.
  livemode: z.literal(false),
  status: z.enum(["open", "complete", "expired"]),
  payment_status: z.enum(["paid", "unpaid", "no_payment_required"]),
  amount_total: z.number().int().positive(),
  currency: z.literal("eur"),
  url: z.url().nullish(),
});

type Session = z.infer<typeof sessionSchema>;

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

/**
 * A Checkout Session has two fields that together say where the payment is.
 * `complete` with `unpaid` is a payment method that settles later (a bank
 * debit, for example): the customer is done and the money is not there yet.
 *
 * Known limit: when such a payment later fails, the session stays `complete`
 * and `unpaid`, so polling alone leaves it `pending` forever. The
 * async_payment_failed webhook (phase 3) is what moves it to `failed`.
 */
function toStatus(session: Session): ProviderStatus {
  if (session.status === "expired") {
    return "expired";
  }
  if (session.status === "open") {
    return "open";
  }
  return session.payment_status === "unpaid" ? "pending" : "paid";
}

function toProviderPayment(body: unknown, checkoutProtocols: readonly string[]): ProviderPayment {
  const parsed = sessionSchema.safeParse(body);
  if (!parsed.success) {
    // Never trust the shape of an external response.
    throw new ProviderUnavailableError("provider returned a session in an unexpected shape", false);
  }
  // The checkout address is shown to users as a link. A javascript: or data:
  // address there would run in the dashboard, so only web addresses pass.
  const checkoutUrl = parsed.data.url ?? undefined;
  if (checkoutUrl !== undefined && !checkoutProtocols.includes(new URL(checkoutUrl).protocol)) {
    throw new ProviderUnavailableError("provider returned an unsafe checkout address", false);
  }
  const currency: Currency = "EUR";
  return {
    id: parsed.data.id,
    status: toStatus(parsed.data),
    amountMinor: parsed.data.amount_total,
    currency,
    checkoutUrl,
  };
}

/**
 * Sorts a failure into "the provider refused this payment" (final) and
 * everything else (the payment may still be created by trying again).
 *
 * A wrong API key, a rate limit or an outage must never be recorded as a
 * refusal: the payment would be marked failed for good.
 */
function toProviderError(error: unknown, refusedStatuses: readonly number[]): Error {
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
  const blamesTheRequest =
    error.param !== undefined || (error.code?.startsWith("amount_") ?? false);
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
  };
}
