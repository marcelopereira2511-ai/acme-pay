import { randomUUID } from "node:crypto";
import type { LightMyRequestResponse } from "fastify";
import type pg from "pg";
import { signWebhook } from "../../src/payments/stripe-webhooks.ts";
import {
  type EventsEnvironment,
  type TestEnvironment,
  type TestUser,
  WEBHOOK_SECRET,
} from "./fixtures.ts";

// Steps several test files share: what a merchant, a customer and the
// provider do, each through the same door they use in the running system.

export interface ApiPayment {
  id: string;
  status: string;
  amount_minor: number;
  provider_payment_id: string;
}

export interface ApiRefund {
  id: string;
  status: string;
  amount_minor: number;
  provider_refund_id: string | null;
}

export async function createPayment(
  env: TestEnvironment,
  user: TestUser,
  amountMinor = 1050,
): Promise<ApiPayment> {
  const response = await env.app.inject({
    method: "POST",
    url: "/v1/payments",
    headers: { ...(await user.headers()), "idempotency-key": randomUUID() },
    payload: { amount_minor: amountMinor, currency: "EUR", description: "Order 1001" },
  });
  if (response.statusCode !== 201) {
    throw new Error(`payment not created: ${response.statusCode} ${response.body}`);
  }
  return response.json().data as ApiPayment;
}

export async function paymentDetail(
  env: TestEnvironment,
  user: TestUser,
  paymentId: string,
  // biome-ignore lint/suspicious/noExplicitAny: a JSON response, read field by field in assertions.
): Promise<any> {
  const response = await env.app.inject({
    method: "GET",
    url: `/v1/payments/${paymentId}`,
    headers: await user.headers(),
  });
  return response.json().data;
}

/** A payment the customer paid, known as paid here through the provider's notification. */
export async function createPaidPayment(
  env: EventsEnvironment,
  user: TestUser,
  amountMinor = 1050,
): Promise<ApiPayment> {
  const payment = await createPayment(env, user, amountMinor);
  await env.simulator.setStatus(payment.provider_payment_id, "paid");
  await env.runInbox();
  return payment;
}

/**
 * The customer paid at the provider and the provider's own notification was lost.
 * For tests that send a notification of their own: the worker asks the provider
 * before it books a capture, so the provider has to agree (F13).
 */
export async function payAtProvider(
  env: EventsEnvironment,
  payment: Pick<ApiPayment, "provider_payment_id">,
): Promise<void> {
  await env.simulator.setDelivery({ mode: "dropped" });
  await env.simulator.setStatus(payment.provider_payment_id, "paid");
  await env.simulator.setDelivery({ mode: "immediate" });
}

/** Asks for a refund as someone who has just verified their second factor. */
export async function requestRefund(
  env: TestEnvironment,
  user: TestUser,
  paymentId: string,
  body: unknown,
  key: string = randomUUID(),
): Promise<LightMyRequestResponse> {
  return env.app.inject({
    method: "POST",
    url: `/v1/payments/${paymentId}/refunds`,
    headers: {
      ...(await user.headers({ aal: "aal2", totpAt: new Date() })),
      "idempotency-key": key,
    },
    payload: body as Record<string, unknown>,
  });
}

/** Debits minus credits over the whole ledger. Must always be zero. */
export async function ledgerSum(env: TestEnvironment): Promise<number> {
  const result = await env.admin.query<{ sum: number }>(
    `SELECT coalesce(sum(CASE direction WHEN 'debit' THEN amount_minor ELSE -amount_minor END), 0)::int AS sum
     FROM ledger_entries`,
  );
  return result.rows[0]?.sum ?? Number.NaN;
}

/** What we owe one merchant: credits minus debits on its merchant_balance account. */
export async function merchantBalance(env: TestEnvironment, merchantId: string): Promise<number> {
  const result = await env.admin.query<{ balance: number }>(
    `SELECT coalesce(sum(CASE direction WHEN 'credit' THEN amount_minor ELSE -amount_minor END), 0)::int AS balance
     FROM ledger_entries
     JOIN ledger_accounts ON ledger_accounts.id = ledger_entries.account_id
     WHERE ledger_accounts.merchant_id = $1 AND ledger_accounts.type = 'merchant_balance'`,
    [merchantId],
  );
  return result.rows[0]?.balance ?? Number.NaN;
}

export async function count(
  env: TestEnvironment,
  sql: string,
  params: unknown[] = [],
): Promise<number> {
  const result = await env.admin.query<{ count: number }>(sql, params);
  return result.rows[0]?.count ?? Number.NaN;
}

export interface EventOptions {
  id?: string;
  livemode?: boolean;
  /** Signed with this secret instead of the real one. */
  secret?: string;
  /** Signed as if at this moment. */
  signedAt?: Date;
}

/** A Checkout Session as Stripe puts it in an event, customer details included. */
export function sessionObject(
  payment: Pick<ApiPayment, "id" | "provider_payment_id" | "amount_minor">,
  status: "open" | "complete" | "expired",
  paymentStatus: "paid" | "unpaid",
): Record<string, unknown> {
  return {
    id: payment.provider_payment_id,
    object: "checkout.session",
    livemode: false,
    status,
    payment_status: paymentStatus,
    amount_total: payment.amount_minor,
    currency: "eur",
    payment_intent: "pi_handmade",
    metadata: { payment_id: payment.id },
    customer_details: { email: "customer@example.com", name: "A Customer" },
  };
}

/**
 * Posts an event to the webhook receiver the way the provider does: a JSON
 * body and a signature over its exact bytes.
 */
export async function postEvent(
  env: EventsEnvironment,
  type: string,
  object: Record<string, unknown>,
  options: EventOptions = {},
): Promise<{ response: LightMyRequestResponse; eventId: string; signature: string }> {
  const eventId = options.id ?? `evt_${randomUUID().replaceAll("-", "")}`;
  const body = JSON.stringify({
    id: eventId,
    object: "event",
    api_version: "test",
    created: Math.floor(Date.now() / 1000),
    livemode: options.livemode ?? false,
    type,
    data: { object },
  });
  const signature = signWebhook(body, options.secret ?? WEBHOOK_SECRET, options.signedAt);
  const response = await env.webhooks.inject({
    method: "POST",
    url: "/webhooks/stripe",
    headers: { "content-type": "application/json", "stripe-signature": signature },
    payload: body,
  });
  return { response, eventId, signature };
}

export interface InboxRecord {
  status: string;
  outcome: string | null;
  attempts: number;
  duplicate_count: number;
  last_error: string | null;
  merchant_id: string | null;
  payment_id: string | null;
  // biome-ignore lint/suspicious/noExplicitAny: stored JSON, read field by field in assertions.
  payload: any;
}

export async function inboxRecord(
  env: TestEnvironment,
  eventId: string,
): Promise<InboxRecord | undefined> {
  const result = await env.admin.query<InboxRecord>(
    `SELECT status, outcome, attempts, duplicate_count, last_error, merchant_id, payment_id, payload
     FROM webhook_inbox WHERE provider_event_id = $1`,
    [eventId],
  );
  return result.rows[0];
}

/**
 * A statement on the superuser connection, inside one merchant, as the services'
 * own transactions are. The outbox triggers refuse to queue an event for a merchant
 * the transaction is not confined to (migration 0008), even for the superuser.
 */
export async function adminInMerchant<Row extends pg.QueryResultRow>(
  env: TestEnvironment,
  merchantId: string,
  sql: string,
  params: unknown[],
): Promise<pg.QueryResult<Row>> {
  await env.admin.query("BEGIN");
  try {
    await env.admin.query("SELECT set_config('app.merchant_id', $1, true)", [merchantId]);
    const result = await env.admin.query<Row>(sql, params);
    await env.admin.query("COMMIT");
    return result;
  } catch (error) {
    await env.admin.query("ROLLBACK");
    throw error;
  }
}
