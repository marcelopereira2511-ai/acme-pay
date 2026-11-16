import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { HttpError } from "../shared/errors.ts";
import type { Currency } from "./money.ts";
import type { ProviderPayment } from "./provider.ts";
import {
  findPayment,
  PAYMENT_COLUMNS,
  type PaymentResponse,
  type PaymentRow,
  recordStatusChange,
  toPaymentResponse,
} from "./records.ts";

/**
 * How long a request may hold a key before a retry with the same key may take
 * over. It must be longer than the slowest provider call: three attempts at
 * the maximum timeout of 30 seconds, plus backoff, is about 92 seconds.
 */
export const LOCK_SECONDS = 120;

const HTTP_CREATED = 201;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;

export interface CreatePaymentInput {
  readonly amount_minor: number;
  readonly currency: Currency;
  readonly description: string;
}

export interface StoredResponse {
  readonly status: number;
  readonly body: { data: PaymentResponse } | { error: { code: string; message: string } };
}

/**
 * Either the answer is already known (the key was used before and the stored
 * response is replayed) or the caller must now talk to the provider for the
 * payment given here, holding the lock identified by `lockToken`.
 */
export type BeginResult =
  | { readonly kind: "replay"; readonly response: StoredResponse }
  | { readonly kind: "proceed"; readonly payment: PaymentRow; readonly lockToken: string };

/** What the provider said about the payment, or that it could not be reached. */
export type ProviderOutcome =
  | { readonly kind: "accepted"; readonly payment: ProviderPayment }
  | { readonly kind: "rejected" }
  | { readonly kind: "unavailable"; readonly needsNewIdempotencyKey: boolean };

interface KeyRow {
  request_hash: string;
  status: "in_progress" | "completed";
  resource_id: string | null;
  response_status: number | null;
  response_body: StoredResponse["body"] | null;
  is_locked: boolean;
}

function inProgress(): HttpError {
  return new HttpError(
    HTTP_CONFLICT,
    "idempotency_in_progress",
    "A request with this Idempotency-Key is still being processed; retry shortly",
  );
}

/** Field order is fixed here, so two requests with the same content always hash the same. */
export function hashRequest(input: CreatePaymentInput): string {
  const canonical = JSON.stringify([input.amount_minor, input.currency, input.description]);
  return createHash("sha256").update(canonical).digest("hex");
}

async function insertPayment(
  client: pg.PoolClient,
  merchantId: string,
  input: CreatePaymentInput,
): Promise<PaymentRow> {
  const inserted = await client.query<PaymentRow>(
    `INSERT INTO payments (merchant_id, amount_minor, currency, description)
     VALUES ($1, $2, $3, $4)
     RETURNING ${PAYMENT_COLUMNS}`,
    [merchantId, input.amount_minor, input.currency, input.description],
  );
  const payment = inserted.rows[0];
  if (payment === undefined) {
    throw new Error("payment missing after insert");
  }
  await recordStatusChange(client, payment, null, payment.status, "api");
  return payment;
}

/**
 * First half of creating a payment, in one transaction: claim the
 * idempotency key and write the payment locally, before the provider is
 * called. If the process dies after this point the payment still exists and
 * a retry with the same key continues from it.
 */
export async function beginCreate(
  client: pg.PoolClient,
  merchantId: string,
  key: string,
  input: CreatePaymentInput,
): Promise<BeginResult> {
  const requestHash = hashRequest(input);
  const lockToken = randomUUID();
  const claimed = await client.query(
    `INSERT INTO idempotency_keys (merchant_id, key, request_hash, status, locked_at, lock_token)
     VALUES ($1, $2, $3, 'in_progress', now(), $4)
     ON CONFLICT (merchant_id, key) DO NOTHING`,
    [merchantId, key, requestHash, lockToken],
  );

  if (claimed.rowCount === 1) {
    const payment = await insertPayment(client, merchantId, input);
    await client.query(
      "UPDATE idempotency_keys SET resource_id = $3 WHERE merchant_id = $1 AND key = $2",
      [merchantId, key, payment.id],
    );
    return { kind: "proceed", payment, lockToken };
  }

  // The key exists. FOR UPDATE makes concurrent requests with it take turns.
  const existing = await client.query<KeyRow>(
    `SELECT request_hash, status, resource_id, response_status, response_body,
            (locked_at IS NOT NULL AND locked_at > now() - make_interval(secs => $3)) AS is_locked
     FROM idempotency_keys
     WHERE merchant_id = $1 AND key = $2
     FOR UPDATE`,
    [merchantId, key, LOCK_SECONDS],
  );
  const row = existing.rows[0];
  if (row === undefined) {
    throw new Error("idempotency key missing after conflict");
  }
  if (row.request_hash !== requestHash) {
    throw new HttpError(
      HTTP_UNPROCESSABLE,
      "idempotency_key_reused",
      "This Idempotency-Key was already used with a different request",
    );
  }
  if (row.status === "completed" && row.response_status !== null && row.response_body !== null) {
    return { kind: "replay", response: { status: row.response_status, body: row.response_body } };
  }
  if (row.is_locked) {
    throw inProgress();
  }

  // An earlier attempt stopped half way (provider down, or the process died).
  // Take over with a new token and continue with the payment it already wrote.
  // From here on the earlier attempt, if it is somehow still running, no
  // longer holds the lock and cannot write the answer.
  const payment = row.resource_id === null ? undefined : await findPayment(client, row.resource_id);
  if (payment === undefined) {
    throw new Error("idempotency key points at no payment");
  }
  await client.query(
    `UPDATE idempotency_keys SET locked_at = now(), lock_token = $3
     WHERE merchant_id = $1 AND key = $2`,
    [merchantId, key, lockToken],
  );
  return { kind: "proceed", payment, lockToken };
}

/** Locks the key row and confirms this request still owns it. */
async function assertLockHeld(
  client: pg.PoolClient,
  merchantId: string,
  key: string,
  lockToken: string,
): Promise<void> {
  const held = await client.query(
    `SELECT 1 FROM idempotency_keys
     WHERE merchant_id = $1 AND key = $2 AND lock_token = $3 AND status = 'in_progress'
     FOR UPDATE`,
    [merchantId, key, lockToken],
  );
  if (held.rowCount === 0) {
    // A retry took the key over. That request writes the answer; this one must not.
    throw inProgress();
  }
}

async function applyOutcome(
  client: pg.PoolClient,
  paymentId: string,
  outcome: Exclude<ProviderOutcome, { kind: "unavailable" }>,
): Promise<void> {
  const updated =
    outcome.kind === "accepted"
      ? await client.query<PaymentRow>(
          `UPDATE payments
           SET provider_payment_id = $2, checkout_url = $3, status = 'open', version = version + 1
           WHERE id = $1 AND status = 'created'
           RETURNING ${PAYMENT_COLUMNS}`,
          [paymentId, outcome.payment.id, outcome.payment.checkoutUrl ?? null],
        )
      : await client.query<PaymentRow>(
          `UPDATE payments SET status = 'failed', version = version + 1
           WHERE id = $1 AND status = 'created'
           RETURNING ${PAYMENT_COLUMNS}`,
          [paymentId],
        );
  const payment = updated.rows[0];
  if (payment !== undefined) {
    await recordStatusChange(client, payment, "created", payment.status, "api");
  }
}

/**
 * Second half, after the provider answered. Returns the response to send, or
 * `undefined` when the provider could not be reached: then nothing is stored
 * as the answer, the key is unlocked, and a retry continues with the same
 * payment and the same provider idempotency key.
 *
 * The response is always built from the payment as it is in the database
 * after this transaction's own update, never from what this request assumed.
 */
export async function finishCreate(
  client: pg.PoolClient,
  merchantId: string,
  key: string,
  lockToken: string,
  paymentId: string,
  outcome: ProviderOutcome,
): Promise<StoredResponse | undefined> {
  await assertLockHeld(client, merchantId, key, lockToken);

  if (outcome.kind === "unavailable") {
    if (outcome.needsNewIdempotencyKey) {
      // The provider will replay this failure for the key that was used, so
      // the retry must present a different one.
      await client.query(
        `UPDATE payments SET provider_attempt = provider_attempt + 1, version = version + 1
         WHERE id = $1 AND status = 'created'`,
        [paymentId],
      );
    }
    await client.query(
      `UPDATE idempotency_keys SET locked_at = NULL, lock_token = NULL
       WHERE merchant_id = $1 AND key = $2`,
      [merchantId, key],
    );
    return undefined;
  }

  await applyOutcome(client, paymentId, outcome);
  const payment = await findPayment(client, paymentId);
  if (payment === undefined) {
    throw new Error("payment missing while finishing its creation");
  }
  const response: StoredResponse =
    payment.status === "failed"
      ? {
          status: HTTP_UNPROCESSABLE,
          body: {
            error: {
              code: "provider_rejected",
              message: "The payment provider refused this payment",
            },
          },
        }
      : { status: HTTP_CREATED, body: { data: toPaymentResponse(payment) } };

  await client.query(
    `UPDATE idempotency_keys
     SET status = 'completed', response_status = $3, response_body = $4,
         locked_at = NULL, lock_token = NULL
     WHERE merchant_id = $1 AND key = $2`,
    [merchantId, key, response.status, JSON.stringify(response.body)],
  );
  return response;
}
