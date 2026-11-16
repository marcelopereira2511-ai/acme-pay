import { z } from "zod";
import { CURRENCIES, toDecimalAmount, toMinorUnits } from "./money.ts";
import {
  type CreateProviderPayment,
  type PaymentProvider,
  type ProviderPayment,
  ProviderRejectedError,
  ProviderUnavailableError,
} from "./provider.ts";
import { PROVIDER_STATUSES } from "./state.ts";

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVER_ERROR = 500;
// Worth another attempt: timeout, conflict with a request in flight, too early, too many.
const RETRYABLE_CLIENT_STATUSES = [408, 409, 425, 429];
// The provider read the request and refused its content. Final.
const REFUSED_ON_CREATE = [HTTP_BAD_REQUEST, HTTP_UNPROCESSABLE];
const REFUSED_ON_READ = [HTTP_BAD_REQUEST, HTTP_NOT_FOUND, HTTP_UNPROCESSABLE];
const MAX_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 200;

// Mollie payment ids. Checked before an id is ever placed in a URL.
const PROVIDER_PAYMENT_ID = /^tr_[A-Za-z0-9]+$/;

// Only the fields this system acts on. Unknown fields are ignored on purpose:
// the provider may add some at any time.
const paymentSchema = z.object({
  id: z.string().regex(PROVIDER_PAYMENT_ID),
  status: z.enum(PROVIDER_STATUSES),
  amount: z.object({ currency: z.enum(CURRENCIES), value: z.string() }),
  _links: z.object({ checkout: z.object({ href: z.url() }).nullish() }).nullish(),
});

export interface MollieOptions {
  /** A test-mode key. Live keys are refused when the configuration is loaded. */
  readonly apiKey: string;
  /** https://api.mollie.com/v2, or the simulator's address. */
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly fetch?: typeof fetch;
  /** Waits between attempts. Replaced in tests so they do not sleep. */
  readonly sleep?: (ms: number) => Promise<void>;
}

function toProviderPayment(body: unknown, checkoutProtocols: readonly string[]): ProviderPayment {
  const parsed = paymentSchema.safeParse(body);
  if (!parsed.success) {
    // Never trust the shape of an external response.
    throw new ProviderUnavailableError("provider returned a payment in an unexpected shape", false);
  }
  // The checkout address is shown to users as a link. A javascript: or data:
  // address there would run in the dashboard, so only web addresses pass.
  const checkout = parsed.data._links?.checkout?.href;
  if (checkout !== undefined && !checkoutProtocols.includes(new URL(checkout).protocol)) {
    throw new ProviderUnavailableError("provider returned an unsafe checkout address", false);
  }
  return {
    id: parsed.data.id,
    status: parsed.data.status,
    amountMinor: toMinorUnits(parsed.data.amount),
    currency: parsed.data.amount.currency,
    checkoutUrl: parsed.data._links?.checkout?.href,
  };
}

function isRetryable(status: number): boolean {
  return RETRYABLE_CLIENT_STATUSES.includes(status) || status >= HTTP_SERVER_ERROR;
}

/** Exponential backoff with full jitter, so retries from many requests do not arrive together. */
function backoffMs(attempt: number): number {
  return Math.random() * BASE_BACKOFF_MS * 2 ** attempt;
}

export function createMollieProvider(options: MollieOptions): PaymentProvider {
  const send = options.fetch ?? fetch;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  // Plain http is accepted only when the provider itself is reached over
  // plain http, which is the local simulator.
  const allowedCheckoutProtocols = baseUrl.startsWith("http://") ? ["http:", "https:"] : ["https:"];

  async function attempt(
    path: string,
    init: RequestInit,
    refusedStatuses: readonly number[],
  ): Promise<ProviderPayment> {
    let response: Response;
    try {
      response = await send(`${baseUrl}${path}`, {
        ...init,
        headers: {
          ...init.headers,
          accept: "application/json",
          authorization: `Bearer ${options.apiKey}`,
        },
        signal: AbortSignal.timeout(options.timeoutMs),
        // A redirect could send the API key to another host.
        redirect: "error",
      });
    } catch {
      throw new ProviderUnavailableError("provider did not answer", true);
    }
    if (refusedStatuses.includes(response.status)) {
      throw new ProviderRejectedError(`provider answered ${response.status}`);
    }
    if (!response.ok) {
      // Everything else, including a wrong API key (401, 403), is our problem
      // or theirs, not the payment's: it must never be recorded as a refusal.
      throw new ProviderUnavailableError(
        `provider answered ${response.status}`,
        isRetryable(response.status),
      );
    }
    return toProviderPayment(
      await response.json().catch(() => undefined),
      allowedCheckoutProtocols,
    );
  }

  // Safe to repeat: reads are idempotent and creation carries an idempotency key.
  async function withRetries(
    path: string,
    init: RequestInit,
    refusedStatuses: readonly number[],
  ): Promise<ProviderPayment> {
    for (let attemptNumber = 0; ; attemptNumber += 1) {
      try {
        return await attempt(path, init, refusedStatuses);
      } catch (error) {
        const isLastAttempt = attemptNumber === MAX_ATTEMPTS - 1;
        const canRetry = error instanceof ProviderUnavailableError && error.retryable;
        if (!canRetry || isLastAttempt) {
          throw error;
        }
        await sleep(backoffMs(attemptNumber));
      }
    }
  }

  return {
    createPayment(input: CreateProviderPayment): Promise<ProviderPayment> {
      const body = {
        amount: toDecimalAmount(input.amountMinor, input.currency),
        description: input.description,
        redirectUrl: input.redirectUrl,
        ...(input.webhookUrl === undefined ? {} : { webhookUrl: input.webhookUrl }),
        metadata: { payment_id: input.paymentId },
      };
      return withRetries(
        "/payments",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": input.idempotencyKey,
          },
          body: JSON.stringify(body),
        },
        REFUSED_ON_CREATE,
      );
    },

    getPayment(providerPaymentId: string): Promise<ProviderPayment> {
      if (!PROVIDER_PAYMENT_ID.test(providerPaymentId)) {
        return Promise.reject(new ProviderRejectedError("not a provider payment id"));
      }
      return withRetries(`/payments/${providerPaymentId}`, { method: "GET" }, REFUSED_ON_READ);
    },
  };
}
