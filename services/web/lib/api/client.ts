import "server-only";

import { z } from "zod";
import { apiUrl, usePreviewFixtures } from "../env";
import { filtersToApiQuery, type PaymentFilters } from "../payment-filters";
import { createClient } from "../supabase/server";
import {
  sampleAudit,
  sampleBalance,
  sampleDeliveries,
  sampleDisputes,
  sampleEndpoints,
  sampleEvalRuns,
  sampleInbox,
  sampleMerchant,
  sampleMyInvitations,
  sampleNotifications,
  samplePaymentDetail,
  samplePayments,
  samplePayouts,
  samplePendingInvitations,
  sampleRecoveryCodeStatus,
  sampleReviews,
  sampleTeam,
} from "./fixtures";
import {
  type AuditEntry,
  auditEntrySchema,
  type Balance,
  balanceSchema,
  type Dispute,
  disputeSchema,
  type EvalRun,
  evalRunSchema,
  type InboxEvent,
  inboxEventSchema,
  type MyInvitation,
  myInvitationSchema,
  type Notification,
  notificationSchema,
  type Page,
  type Payment,
  type PaymentDetail,
  type Payout,
  type PendingInvitation,
  paymentDetailSchema,
  paymentSchema,
  payoutSchema,
  pendingInvitationSchema,
  type RefundReason,
  type ReportAnswer,
  type Review,
  ROLES,
  type Role,
  reportAnswerSchema,
  reviewSchema,
  type SupportAnswer,
  supportAnswerSchema,
  type TeamMember,
  teamMemberSchema,
  type WebhookDelivery,
  type WebhookEndpoint,
  webhookDeliverySchema,
  webhookEndpointSchema,
} from "./types";

const membershipSchema = z.object({
  merchant_id: z.string(),
  merchant_name: z.string(),
  role: z.enum(ROLES),
  is_demo: z.boolean(),
});
export type Membership = z.infer<typeof membershipSchema>;

const meSchema = z.object({
  user_id: z.string(),
  assurance_level: z.enum(["aal1", "aal2"]),
  terms: z.object({ current_version: z.string(), accepted: z.boolean() }),
  memberships: z.array(membershipSchema),
  invitations_enabled: z.boolean(),
});
export type Me = z.infer<typeof meSchema>;

/** The caller is not authenticated; the caller should redirect to sign-in. */
export class UnauthorizedError extends Error {
  override readonly name = "UnauthorizedError";
}

/**
 * The API said the account was erased (ADR 0017) while its sign-in still works:
 * an erasure that stopped before the identity provider was reached. It is an
 * unauthorized error too, so every caller that sends people to sign in keeps
 * working, and the few that can tell them to finish deleting ask for this one first.
 */
export class AccountErasedError extends UnauthorizedError {}

/**
 * The API said the session has lasted longer than it may (ADR 0047). The token was genuine, so
 * the sign-in form is the right place to go, with a word on why. An unauthorized error too.
 */
export class SessionExpiredError extends UnauthorizedError {}

/** What a 401 means, read from its code: a bad token, an account erased half way, or a session that ran out. */
async function unauthorizedFrom(response: Response): Promise<UnauthorizedError> {
  const body: unknown = await response.json().catch(() => null);
  const code = errorCodeOf(body);
  if (code === "account_erased") {
    return new AccountErasedError("the account was erased");
  }
  if (code === "session_expired") {
    return new SessionExpiredError("the session has ended");
  }
  return new UnauthorizedError("api rejected the token");
}

export class ApiError extends Error {
  override readonly name = "ApiError";
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const HTTP_UNAUTHORIZED = 401;
const HTTP_UNPROCESSABLE = 422;

async function accessToken(): Promise<string> {
  const supabase = await createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (session?.access_token === undefined) {
    throw new UnauthorizedError("no session");
  }
  return session.access_token;
}

interface FetchOptions {
  readonly merchantId?: string;
  /** Query string already encoded, without the leading `?`. */
  readonly query?: string;
  /** Gives up after this long. Unset: waits as long as the runtime does. */
  readonly timeoutMs?: number;
}

/** Fetches a path and returns the parsed JSON body, throwing on any API error. */
async function apiGetBody(
  path: string,
  options: FetchOptions,
): Promise<{ data?: unknown; next_cursor?: unknown }> {
  const token = await accessToken();
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (options.merchantId !== undefined) {
    headers["x-merchant-id"] = options.merchantId;
  }
  const url = `${apiUrl}/v1${path}${options.query ? `?${options.query}` : ""}`;
  const response = await fetch(url, {
    headers,
    cache: "no-store",
    ...(options.timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(options.timeoutMs) }),
  });
  if (response.status === HTTP_UNAUTHORIZED) {
    throw await unauthorizedFrom(response);
  }
  const body = (await response.json()) as {
    data?: unknown;
    next_cursor?: unknown;
    error?: { code: string; message: string };
  };
  if (!response.ok) {
    const error = body.error ?? { code: "error", message: "Request failed" };
    throw new ApiError(response.status, error.code, error.message);
  }
  return body;
}

/** A single resource or a plain array: the API wraps it as `{ data: ... }`. */
async function apiGet<T>(
  path: string,
  schema: z.ZodType<T>,
  options: FetchOptions = {},
): Promise<T> {
  const body = await apiGetBody(path, options);
  return schema.parse(body.data);
}

/**
 * A paginated list: the API answers `{ data: [...], next_cursor }`, so the
 * schema describes the whole body. Unwrapping `data` here would drop the cursor.
 */
async function apiGetPage<T>(
  path: string,
  schema: z.ZodType<T>,
  options: FetchOptions = {},
): Promise<T> {
  const body = await apiGetBody(path, options);
  return schema.parse({ data: body.data, next_cursor: body.next_cursor ?? null });
}

const HTTP_NO_CONTENT = 204;

/** A state-changing call with no response body to parse (e.g. accepting terms). */
async function apiPost(path: string, body: unknown): Promise<void> {
  const token = await accessToken();
  const response = await fetch(`${apiUrl}/v1${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  if (response.status === HTTP_UNAUTHORIZED) {
    throw await unauthorizedFrom(response);
  }
  if (!response.ok && response.status !== HTTP_NO_CONTENT) {
    const parsed = (await response.json().catch(() => ({}))) as {
      error?: { code: string; message: string };
    };
    const error = parsed.error ?? { code: "error", message: "Request failed" };
    throw new ApiError(response.status, error.code, error.message);
  }
}

export async function acceptTerms(version: string): Promise<void> {
  if (usePreviewFixtures) {
    return;
  }
  await apiPost("/terms/accept", { version });
}

/** What the API said to a refund request. Only the status and the code are kept. */
export type RefundResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: number; readonly code: string };

export interface RefundRequest {
  /** Whole minor units (1050 is 10.50), never a decimal. */
  readonly amountMinor: number;
  readonly reason: RefundReason | undefined;
}

// A refund is two provider calls at worst; past this the outcome is unknown and
// the person is told to check the list, not that it failed.
const REFUND_TIMEOUT_MS = 30_000;

/**
 * Asks the API to refund part or all of a payment. The Idempotency-Key makes a
 * retry of the same request safe: the API answers it with the refund it already
 * made instead of making another. An answer that never arrives is reported as
 * status 0, because the refund may or may not have been made.
 */
export async function postRefund(
  merchantId: string,
  paymentId: string,
  request: RefundRequest,
  idempotencyKey: string,
): Promise<RefundResult> {
  if (usePreviewFixtures) {
    return { ok: false, status: 0, code: "preview_unavailable" };
  }
  const token = await accessToken();
  let response: Response;
  try {
    response = await fetch(`${apiUrl}/v1/payments/${encodeURIComponent(paymentId)}/refunds`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-merchant-id": merchantId,
        "idempotency-key": idempotencyKey,
      },
      body: JSON.stringify({
        amount_minor: request.amountMinor,
        ...(request.reason === undefined ? {} : { reason: request.reason }),
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(REFUND_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 0, code: "network" };
  }
  if (response.status === HTTP_UNAUTHORIZED) {
    throw await unauthorizedFrom(response);
  }
  // Any body, any shape: a literal null or a page of HTML must not throw here,
  // after a refund that may already have been made.
  const body: unknown = await response.json().catch(() => null);
  if (response.ok) {
    return refundOutcome(body);
  }
  return { ok: false, status: response.status, code: errorCodeOf(body) };
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function errorCodeOf(body: unknown): string {
  const code = recordOf(recordOf(body)?.error)?.code;
  return typeof code === "string" ? code : "error";
}

/**
 * The API answers 200 to a repeated Idempotency-Key with the refund it already
 * made, whatever became of it. So a 200 is only a success if that refund is not
 * refused (it is a refusal, shown as one) and not still unfinished (it may not
 * exist at the provider yet, which is not something to call done).
 */
function refundOutcome(body: unknown): RefundResult {
  const status = recordOf(recordOf(body)?.data)?.status;
  if (status === "failed") {
    return { ok: false, status: HTTP_UNPROCESSABLE, code: "provider_rejected" };
  }
  if (status === "created") {
    return { ok: false, status: 0, code: "unconfirmed" };
  }
  return { ok: true };
}

/** What the API said to a request about the person's own account. Only the status and the code are kept. */
export type AccountResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: number; readonly code: string };

export type ExportResult =
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly status: number; readonly code: string };

// Erasing waits for the identity provider, and an export reads a few lists.
const ACCOUNT_TIMEOUT_MS = 30_000;
const HTTP_BAD_GATEWAY = 502;

/**
 * Asks the API to erase the signed-in person's own account (ADR 0017). It names
 * no one and no merchant: the API reads who from the token. Asking twice is
 * harmless, so an answer that never came is reported as status 0 and the person
 * may simply try again.
 */
export async function postErasure(): Promise<AccountResult> {
  if (usePreviewFixtures) {
    return { ok: false, status: 0, code: "preview_unavailable" };
  }
  const token = await accessToken();
  let response: Response;
  try {
    response = await fetch(`${apiUrl}/v1/me/erasure`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(ACCOUNT_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 0, code: "network" };
  }
  if (response.status === HTTP_UNAUTHORIZED) {
    throw await unauthorizedFrom(response);
  }
  if (response.ok) {
    return { ok: true };
  }
  const body: unknown = await response.json().catch(() => null);
  return { ok: false, status: response.status, code: errorCodeOf(body) };
}

const MUTATION_TIMEOUT_MS = 15_000;

/** What the API said to a change of the team. Only the status and the code are kept. */
export type TeamResult = AccountResult;

export type MerchantResult = AccountResult;

interface Mutation {
  readonly method: "POST" | "PATCH" | "DELETE";
  /** The path under /v1, already encoded. */
  readonly path: string;
  readonly body?: unknown;
  /** The merchant the request is for; none for what is about the person alone. */
  readonly merchantId?: string;
  /** Use this access token instead of reading the session's cookies (see postAuthenticatorRecovery). */
  readonly token?: string;
  /** Gives up after this long. Unset: the usual time for a change. */
  readonly timeoutMs?: number;
  /** For a change that moves money: sending it twice must make it once. */
  readonly idempotencyKey?: string;
}

/**
 * A change made through the API as the signed-in person. Only the status and the error's code
 * come back: what the API wrote is never shown, and a 401 is the sign-in's to handle.
 */
/** The request, or `network` if it never got an answer. A 401 is the sign-in's to handle. */
async function exchange(request: Mutation): Promise<Response | "network"> {
  const token = request.token ?? (await accessToken());
  let response: Response;
  try {
    response = await fetch(`${apiUrl}/v1${request.path}`, {
      method: request.method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(request.merchantId === undefined ? {} : { "x-merchant-id": request.merchantId }),
        ...(request.idempotencyKey === undefined
          ? {}
          : { "idempotency-key": request.idempotencyKey }),
        ...(request.body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      cache: "no-store",
      signal: AbortSignal.timeout(request.timeoutMs ?? MUTATION_TIMEOUT_MS),
    });
  } catch {
    return "network";
  }
  if (response.status === HTTP_UNAUTHORIZED) {
    throw await unauthorizedFrom(response);
  }
  return response;
}

async function mutate(request: Mutation): Promise<AccountResult> {
  if (usePreviewFixtures) {
    return { ok: false, status: 0, code: "preview_unavailable" };
  }
  const response = await exchange(request);
  if (response === "network") {
    return { ok: false, status: 0, code: "network" };
  }
  if (response.ok) {
    return { ok: true };
  }
  const body: unknown = await response.json().catch(() => null);
  return { ok: false, status: response.status, code: errorCodeOf(body) };
}

/** What the API said to a request that makes or rotates an endpoint's secret. */
export type SecretResult =
  | {
      readonly ok: true;
      readonly endpointId: string;
      readonly secret: string;
      readonly secretVersion: number;
    }
  | { readonly ok: false; readonly status: number; readonly code: string };

// What the API makes: a secret in the form the standard's libraries read. Anything else is not one to show.
const secretAnswerSchema = z.object({
  data: z.object({
    id: z.uuid(),
    secret: z.string().regex(/^whsec_[A-Za-z0-9+/]{43}=$/),
    secret_version: z.number().int().min(1),
  }),
});

/**
 * A change that answers with a secret, shown once and kept nowhere here. An answer that is not an
 * endpoint with a secret is not handed on as one: the change may have been made and not read, and
 * rotating again makes a new one.
 */
async function mutateForSecret(request: Mutation): Promise<SecretResult> {
  if (usePreviewFixtures) {
    return { ok: false, status: 0, code: "preview_unavailable" };
  }
  const response = await exchange(request);
  if (response === "network") {
    return { ok: false, status: 0, code: "network" };
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    return { ok: false, status: response.status, code: errorCodeOf(body) };
  }
  const parsed = secretAnswerSchema.safeParse(body);
  return parsed.success
    ? {
        ok: true,
        endpointId: parsed.data.data.id,
        secret: parsed.data.data.secret,
        secretVersion: parsed.data.data.secret_version,
      }
    : { ok: false, status: 0, code: "unreadable" };
}

/** What the API said to a question for an assistant. Only the status and the code are kept on a refusal. */
export type AskResult<Answer> =
  | { readonly ok: true; readonly answer: Answer }
  | { readonly ok: false; readonly status: number; readonly code: string };

// A model can take a while (the API itself waits 30 s for the agents service).
const ASK_TIMEOUT_MS = 45_000;

const answerEnvelope = <Answer>(schema: z.ZodType<Answer>) => z.object({ data: schema });

/**
 * Puts a question to an assistant as the signed-in person, for a merchant. The answer is read against
 * its shape and handed on only if it is one; nothing the API wrote on a refusal is kept but its code.
 */
async function ask<Answer>(
  path: string,
  merchantId: string,
  question: string,
  schema: z.ZodType<Answer>,
): Promise<AskResult<Answer>> {
  if (usePreviewFixtures) {
    return { ok: false, status: 0, code: "preview_unavailable" };
  }
  const response = await exchange({
    method: "POST",
    path,
    body: { question },
    merchantId,
    timeoutMs: ASK_TIMEOUT_MS,
  });
  if (response === "network") {
    return { ok: false, status: 0, code: "network" };
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    return { ok: false, status: response.status, code: errorCodeOf(body) };
  }
  const parsed = answerEnvelope(schema).safeParse(body);
  return parsed.success
    ? { ok: true, answer: parsed.data.data }
    : { ok: false, status: 0, code: "unreadable" };
}

/** Asks the support assistant. It reads payments as the person asking. */
export function postSupportQuestion(
  merchantId: string,
  question: string,
): Promise<AskResult<SupportAnswer>> {
  return ask("/support/questions", merchantId, question, supportAnswerSchema);
}

/** Asks the data a question in words: the API checks and runs the query the model proposes. */
export function postReportQuestion(
  merchantId: string,
  question: string,
): Promise<AskResult<ReportAnswer>> {
  return ask("/reports/questions", merchantId, question, reportAnswerSchema);
}

/** Makes a merchant for the signed-in person. The API decides everything but the name. */
export function postMerchant(name: string): Promise<MerchantResult> {
  return mutate({ method: "POST", path: "/merchants", body: { name } });
}

/** What the API said to a request for recovery codes. Only the status and the code are kept on a refusal. */
export type RecoveryCodesResult =
  | { readonly ok: true; readonly codes: string[] }
  | { readonly ok: false; readonly status: number; readonly code: string };

// What the API makes: groups of upper-case letters and digits. Anything else is not a code to show.
const recoveryCodesSchema = z.object({
  data: z.object({
    codes: z
      .array(z.string().regex(/^[A-Z0-9]{4}(-[A-Z0-9]{4}){3}$/))
      .min(1)
      .max(50),
  }),
});

const recoveryCodeStatusSchema = z.object({
  remaining: z.number().int().nonnegative(),
  created_at: z.iso.datetime().nullable(),
});
export type RecoveryCodeStatus = z.infer<typeof recoveryCodeStatusSchema>;

/**
 * Asks the API for a new set of recovery codes (ADR 0036). It names nobody and no merchant: the
 * API reads who from the token, and needs a recent second factor. The codes in the answer are
 * shown once and kept nowhere here; an answer that is not a list of codes is not handed on as one.
 */
export async function postRecoveryCodes(): Promise<RecoveryCodesResult> {
  if (usePreviewFixtures) {
    return { ok: false, status: 0, code: "preview_unavailable" };
  }
  const token = await accessToken();
  let response: Response;
  try {
    response = await fetch(`${apiUrl}/v1/me/recovery-codes`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(MUTATION_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 0, code: "network" };
  }
  if (response.status === HTTP_UNAUTHORIZED) {
    throw await unauthorizedFrom(response);
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    return { ok: false, status: response.status, code: errorCodeOf(body) };
  }
  const parsed = recoveryCodesSchema.safeParse(body);
  // The codes may have been made and not read: trying again replaces them.
  return parsed.success
    ? { ok: true, codes: parsed.data.data.codes }
    : { ok: false, status: 0, code: "unreadable" };
}

/**
 * Spends a recovery code, which has the person's authenticator removed. The API checks the rest,
 * among it that the token carries a password verified a moment ago. The token is the one the
 * password sign-in has just returned, passed on as it is: reading it back from the session's
 * cookies would depend on the cookies written a moment earlier in the same request being visible.
 */
export function postAuthenticatorRecovery(
  code: string,
  accessToken: string,
): Promise<AccountResult> {
  return mutate({
    method: "POST",
    path: "/me/authenticator-recovery",
    body: { code },
    token: accessToken,
  });
}

/** How many recovery codes the signed-in person has left, and since when. */
export async function getRecoveryCodeStatus(): Promise<RecoveryCodeStatus> {
  if (usePreviewFixtures) {
    return sampleRecoveryCodeStatus;
  }
  return apiGet("/me/recovery-codes", recoveryCodeStatusSchema);
}

/** What the API said to a request to create a payment. Only the id, or the status and the code. */
export type PaymentCreateResult =
  | { readonly ok: true; readonly paymentId: string }
  | { readonly ok: false; readonly status: number; readonly code: string };

export interface PaymentRequest {
  /** Whole minor units (1050 is 10.50), never a decimal. */
  readonly amountMinor: number;
  readonly currency: string;
  readonly description: string;
}

// Creating a payment is a call to the provider between two transactions; past this the outcome is
// unknown and the person is told to send the same request again, not that it failed.
const PAYMENT_CREATE_TIMEOUT_MS = 30_000;

/**
 * Asks the API to create a payment. The Idempotency-Key makes sending the same request again
 * safe: the API answers it with the payment it already made (or continues one the provider had
 * not yet answered). An answer that never arrives, or a success that is not a payment, is
 * reported as status 0, because the payment may or may not exist.
 */
export async function postPayment(
  merchantId: string,
  request: PaymentRequest,
  idempotencyKey: string,
): Promise<PaymentCreateResult> {
  if (usePreviewFixtures) {
    return { ok: false, status: 0, code: "preview_unavailable" };
  }
  const token = await accessToken();
  let response: Response;
  try {
    response = await fetch(`${apiUrl}/v1/payments`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-merchant-id": merchantId,
        "idempotency-key": idempotencyKey,
      },
      body: JSON.stringify({
        amount_minor: request.amountMinor,
        currency: request.currency,
        description: request.description,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(PAYMENT_CREATE_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 0, code: "network" };
  }
  if (response.status === HTTP_UNAUTHORIZED) {
    throw await unauthorizedFrom(response);
  }
  // Any body, any shape: a literal null or a page of HTML must not throw here, after a payment
  // that may already have been made.
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    return { ok: false, status: response.status, code: errorCodeOf(body) };
  }
  const id = z.uuid().safeParse(recordOf(recordOf(body)?.data)?.id);
  return id.success
    ? { ok: true, paymentId: id.data }
    : { ok: false, status: 0, code: "unreadable" };
}

/** Invites an address to the merchant. The API decides whether the caller may, and what the role may be. */
export function postInvitation(
  merchantId: string,
  email: string,
  role: Role,
): Promise<AccountResult> {
  return mutate({ method: "POST", path: "/invitations", body: { email, role }, merchantId });
}

/** Takes an invitation of the merchant back. */
export function deleteInvitation(merchantId: string, id: string): Promise<AccountResult> {
  return mutate({ method: "DELETE", path: `/invitations/${encodeURIComponent(id)}`, merchantId });
}

/** Accepts or declines an invitation made for the signed-in person. */
export function answerInvitation(id: string, verb: "accept" | "decline"): Promise<AccountResult> {
  return mutate({ method: "POST", path: `/me/invitations/${encodeURIComponent(id)}/${verb}` });
}

/** Acknowledges a finding of the review queue with a note. The API decides whether the caller may. */
export function postReviewAcknowledge(
  merchantId: string,
  paymentId: string,
  note: string,
): Promise<AccountResult> {
  return mutate({
    method: "POST",
    path: `/reviews/${encodeURIComponent(paymentId)}/acknowledge`,
    body: { note },
    merchantId,
  });
}

/** Sends a failed webhook of the merchant back to the worker. The API decides whether the caller may. */
export function postWebhookRetry(merchantId: string, eventId: string): Promise<AccountResult> {
  return mutate({
    method: "POST",
    path: `/webhooks/inbox/${encodeURIComponent(eventId)}/retry`,
    merchantId,
  });
}

/** Registers an address that receives the merchant's events. The API checks the address and decides who may. */
export function postWebhookEndpoint(merchantId: string, url: string): Promise<SecretResult> {
  return mutateForSecret({ method: "POST", path: "/webhook-endpoints", body: { url }, merchantId });
}

/** Turns an endpoint on or off, or changes its address. */
export function patchWebhookEndpoint(
  merchantId: string,
  endpointId: string,
  change: { readonly enabled?: boolean; readonly url?: string },
): Promise<AccountResult> {
  return mutate({
    method: "PATCH",
    path: `/webhook-endpoints/${encodeURIComponent(endpointId)}`,
    body: change,
    merchantId,
  });
}

/** Makes a new secret for an endpoint; the old one stops working at once. */
export function postEndpointRotation(
  merchantId: string,
  endpointId: string,
): Promise<SecretResult> {
  return mutateForSecret({
    method: "POST",
    path: `/webhook-endpoints/${encodeURIComponent(endpointId)}/rotate-secret`,
    merchantId,
  });
}

/** Removes an endpoint and its history. */
export function deleteWebhookEndpoint(
  merchantId: string,
  endpointId: string,
): Promise<AccountResult> {
  return mutate({
    method: "DELETE",
    path: `/webhook-endpoints/${encodeURIComponent(endpointId)}`,
    merchantId,
  });
}

/** Queues a test delivery to an endpoint. */
export function postEndpointTest(merchantId: string, endpointId: string): Promise<AccountResult> {
  return mutate({
    method: "POST",
    path: `/webhook-endpoints/${encodeURIComponent(endpointId)}/test`,
    merchantId,
  });
}

/** Queues a copy of a delivery to be sent again. */
export function postDeliveryResend(merchantId: string, deliveryId: string): Promise<AccountResult> {
  return mutate({
    method: "POST",
    path: `/webhook-deliveries/${encodeURIComponent(deliveryId)}/resend`,
    merchantId,
  });
}

/** Gives a member of the team another role. The API decides whether the caller may. */
export function patchTeamRole(merchantId: string, userId: string, role: Role): Promise<TeamResult> {
  return mutate({
    method: "PATCH",
    path: `/team/${encodeURIComponent(userId)}`,
    body: { role },
    merchantId,
  });
}

/** Removes a member from the team. The API decides whether the caller may. */
export function deleteTeamMember(merchantId: string, userId: string): Promise<TeamResult> {
  return mutate({ method: "DELETE", path: `/team/${encodeURIComponent(userId)}`, merchantId });
}

/**
 * Reads a copy of the signed-in person's own data. What comes back is checked
 * to be what it should be before anyone is handed it as a file: a proxy's error
 * page with a 200 must not be downloaded as "my data".
 */
export async function getExport(): Promise<ExportResult> {
  if (usePreviewFixtures) {
    return { ok: false, status: 0, code: "preview_unavailable" };
  }
  const token = await accessToken();
  let response: Response;
  try {
    response = await fetch(`${apiUrl}/v1/me/export`, {
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(ACCOUNT_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 0, code: "network" };
  }
  if (response.status === HTTP_UNAUTHORIZED) {
    throw await unauthorizedFrom(response);
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    return { ok: false, status: response.status, code: errorCodeOf(body) };
  }
  const data = recordOf(recordOf(body)?.data);
  if (data === undefined || Array.isArray(data) || typeof data.user_id !== "string") {
    return { ok: false, status: HTTP_BAD_GATEWAY, code: "bad_response" };
  }
  return { ok: true, data };
}

/** What the API said to a request for a CSV file. Only the text, or the status and the code. */
export type CsvResult =
  | { readonly ok: true; readonly body: string }
  | { readonly ok: false; readonly status: number; readonly code: string };

// A file of up to ten thousand rows, built from the merchant's whole history.
const CSV_TIMEOUT_MS = 60_000;
const CSV_CONTENT_TYPE = /^text\/csv\b/i;

/**
 * Reads one of the merchant's CSV files (ADR 0038). What comes back is checked to be a CSV file
 * before anyone is handed it as one: a proxy's error page with a 200 must not be saved as "my
 * payments". The text is kept as the API wrote it.
 */
export async function getCsvExport(
  merchantId: string,
  kind: string,
  query: Readonly<Record<string, string>>,
): Promise<CsvResult> {
  if (usePreviewFixtures) {
    return { ok: false, status: 0, code: "preview_unavailable" };
  }
  const token = await accessToken();
  const search = new URLSearchParams(query).toString();
  let response: Response;
  try {
    response = await fetch(
      `${apiUrl}/v1/exports/${encodeURIComponent(kind)}.csv${search === "" ? "" : `?${search}`}`,
      {
        headers: { authorization: `Bearer ${token}`, "x-merchant-id": merchantId },
        cache: "no-store",
        signal: AbortSignal.timeout(CSV_TIMEOUT_MS),
      },
    );
  } catch {
    return { ok: false, status: 0, code: "network" };
  }
  if (response.status === HTTP_UNAUTHORIZED) {
    throw await unauthorizedFrom(response);
  }
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    return { ok: false, status: response.status, code: errorCodeOf(body) };
  }
  if (!CSV_CONTENT_TYPE.test(response.headers.get("content-type") ?? "")) {
    return { ok: false, status: HTTP_BAD_GATEWAY, code: "bad_response" };
  }
  // Not response.text(), which drops a byte order mark: the file starts with one on purpose, so a
  // spreadsheet reads it as UTF-8, and it must reach the person's disk. The timeout covers the
  // body too, so a connection that drops half way is an answer that never came, not a crash.
  try {
    const bytes = await response.arrayBuffer();
    return { ok: true, body: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) };
  } catch {
    return { ok: false, status: 0, code: "network" };
  }
}

const DEFAULT_PAGE_SIZE = 25;

function pageQuery(
  cursor: string | undefined,
  extra: Readonly<Record<string, string>> = {},
  limit = DEFAULT_PAGE_SIZE,
): string {
  const params = new URLSearchParams({ limit: String(limit), ...extra });
  if (cursor !== undefined) {
    params.set("cursor", cursor);
  }
  return params.toString();
}

// --- Reads the dashboards use. Each returns fixtures in preview mode. ---

export async function getMe(): Promise<Me> {
  if (usePreviewFixtures) {
    return {
      user_id: "preview-user",
      assurance_level: "aal2",
      terms: { current_version: "2026-11-15", accepted: true },
      memberships: [
        {
          merchant_id: sampleMerchant.id,
          merchant_name: sampleMerchant.name,
          role: sampleMerchant.role,
          is_demo: sampleMerchant.is_demo,
        },
      ],
      invitations_enabled: true,
    };
  }
  return apiGet("/me", meSchema);
}

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;

interface RawPage<Item> {
  readonly data: Item[];
  readonly next_cursor: string | null;
}

/**
 * Reads one page, turning a rejected cursor into the first page rather than an
 * error: a malformed `?cursor=` in the URL should not take the screen down.
 */
async function fetchPage<Item>(
  path: string,
  schema: z.ZodType<RawPage<Item>>,
  merchantId: string,
  cursor: string | undefined,
  extra: Readonly<Record<string, string>> = {},
): Promise<Page<Item>> {
  const read = async (c: string | undefined): Promise<Page<Item>> => {
    const page = await apiGetPage(path, schema, { merchantId, query: pageQuery(c, extra) });
    return { data: page.data, nextCursor: page.next_cursor };
  };
  try {
    return await read(cursor);
  } catch (error) {
    if (cursor !== undefined && error instanceof ApiError && error.status === HTTP_BAD_REQUEST) {
      return read(undefined);
    }
    throw error;
  }
}

const paymentPageSchema = z.object({
  data: z.array(paymentSchema),
  next_cursor: z.string().nullable(),
});

export interface ListPaymentsOptions {
  readonly cursor?: string;
  readonly filters?: PaymentFilters;
}

/** One page of payments, newest first. The preview build shows its samples whatever the filters. */
export async function listPayments(
  merchantId: string,
  options: ListPaymentsOptions = {},
): Promise<Page<Payment>> {
  if (usePreviewFixtures) {
    return { data: samplePayments, nextCursor: null };
  }
  const extra = options.filters === undefined ? {} : filtersToApiQuery(options.filters);
  return fetchPage("/payments", paymentPageSchema, merchantId, options.cursor, extra);
}

export async function getPaymentDetail(
  merchantId: string,
  id: string,
): Promise<PaymentDetail | undefined> {
  if (usePreviewFixtures) {
    return samplePaymentDetail(id);
  }
  // A non-uuid id (a typo in the URL) is "not found", never a 500.
  if (!z.uuid().safeParse(id).success) {
    return undefined;
  }
  try {
    return await apiGet(`/payments/${encodeURIComponent(id)}`, paymentDetailSchema, { merchantId });
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.status === HTTP_NOT_FOUND || error.status === HTTP_BAD_REQUEST)
    ) {
      return undefined;
    }
    throw error;
  }
}

const inboxPageSchema = z.object({
  data: z.array(inboxEventSchema),
  next_cursor: z.string().nullable(),
});

export async function listInbox(merchantId: string, cursor?: string): Promise<Page<InboxEvent>> {
  if (usePreviewFixtures) {
    return { data: sampleInbox, nextCursor: null };
  }
  return fetchPage("/webhooks/inbox", inboxPageSchema, merchantId, cursor);
}

const teamPageSchema = z.object({
  data: z.array(teamMemberSchema),
  next_cursor: z.string().nullable(),
});

export async function listTeam(merchantId: string, cursor?: string): Promise<Page<TeamMember>> {
  if (usePreviewFixtures) {
    return { data: sampleTeam, nextCursor: null };
  }
  return fetchPage("/team", teamPageSchema, merchantId, cursor);
}

const auditPageSchema = z.object({
  data: z.array(auditEntrySchema),
  next_cursor: z.string().nullable(),
});

export interface ListAuditOptions {
  readonly cursor?: string;
  readonly action?: string;
}

/** One page of the audit log, newest first. The preview build shows its samples whatever the filter. */
export async function listAudit(
  merchantId: string,
  options: ListAuditOptions = {},
): Promise<Page<AuditEntry>> {
  if (usePreviewFixtures) {
    return { data: sampleAudit, nextCursor: null };
  }
  const extra: Record<string, string> =
    options.action === undefined ? {} : { action: options.action };
  return fetchPage("/audit", auditPageSchema, merchantId, options.cursor, extra);
}

/** What the merchant is owed, read from the ledger by the API (ADR 0044). */
export async function getBalance(merchantId: string): Promise<Balance> {
  if (usePreviewFixtures) {
    return sampleBalance;
  }
  return apiGet("/balance", balanceSchema, { merchantId });
}

const payoutPageSchema = z.object({
  data: z.array(payoutSchema),
  next_cursor: z.string().nullable(),
});

/** One page of the merchant's simulated payouts, newest first. */
export async function listPayouts(merchantId: string, cursor?: string): Promise<Page<Payout>> {
  if (usePreviewFixtures) {
    return { data: samplePayouts, nextCursor: null };
  }
  return fetchPage("/payouts", payoutPageSchema, merchantId, cursor);
}

const disputePageSchema = z.object({
  data: z.array(disputeSchema),
  next_cursor: z.string().nullable(),
});

/** One page of the provider's disputes about the merchant's payments, newest first. */
export async function listDisputes(merchantId: string, cursor?: string): Promise<Page<Dispute>> {
  if (usePreviewFixtures) {
    return { data: sampleDisputes, nextCursor: null };
  }
  return fetchPage("/disputes", disputePageSchema, merchantId, cursor);
}

/**
 * Asks the API for a simulated payout. The Idempotency-Key makes sending the same request again
 * safe: the API answers it with the payout it already made. An answer that never arrives is
 * status 0, because the payout may or may not exist.
 */
export function postPayout(
  merchantId: string,
  amountMinor: number,
  idempotencyKey: string,
): Promise<AccountResult> {
  return mutate({
    method: "POST",
    path: "/payouts",
    body: { amount_minor: amountMinor },
    merchantId,
    idempotencyKey,
  });
}

/** The merchant's review queue: open findings first, then the acknowledged ones. */
export async function listReviews(merchantId: string): Promise<Review[]> {
  if (usePreviewFixtures) {
    return sampleReviews;
  }
  return apiGet("/reviews", z.array(reviewSchema), { merchantId });
}

/** The merchant's webhook endpoints, oldest first. The secret is not in the list. */
export async function listWebhookEndpoints(merchantId: string): Promise<WebhookEndpoint[]> {
  if (usePreviewFixtures) {
    return sampleEndpoints;
  }
  return apiGet("/webhook-endpoints", z.array(webhookEndpointSchema), { merchantId });
}

const deliveryPageSchema = z.object({
  data: z.array(webhookDeliverySchema),
  next_cursor: z.string().nullable(),
});

/** One page of an endpoint's deliveries, newest first. */
export async function listEndpointDeliveries(
  merchantId: string,
  endpointId: string,
  cursor?: string,
): Promise<Page<WebhookDelivery>> {
  if (usePreviewFixtures) {
    return { data: sampleDeliveries, nextCursor: null };
  }
  return fetchPage(
    `/webhook-endpoints/${encodeURIComponent(endpointId)}/deliveries`,
    deliveryPageSchema,
    merchantId,
    cursor,
  );
}

const notificationPageSchema = z.object({
  data: z.array(notificationSchema),
  next_cursor: z.string().nullable(),
});

/** One page of what the signed-in person was told of for this merchant, newest first. */
export async function listNotifications(
  merchantId: string,
  cursor?: string,
): Promise<Page<Notification>> {
  if (usePreviewFixtures) {
    return { data: sampleNotifications, nextCursor: null };
  }
  return fetchPage("/notifications", notificationPageSchema, merchantId, cursor);
}

const unreadSchema = z.object({ count: z.number().int().min(0) });

// Read on every full page load, for a courtesy: a slow answer is not waited for.
const UNREAD_COUNT_TIMEOUT_MS = 1500;

/** How many notifications are unread (up to a hundred). */
export async function getUnreadCount(merchantId: string): Promise<number> {
  if (usePreviewFixtures) {
    return sampleNotifications.filter((item) => item.read_at === null).length;
  }
  const answer = await apiGet("/notifications/unread", unreadSchema, {
    merchantId,
    timeoutMs: UNREAD_COUNT_TIMEOUT_MS,
  });
  return answer.count;
}

/** Marks one notification read. The API says whether it is the person's. */
export function postNotificationRead(merchantId: string, id: string): Promise<AccountResult> {
  return mutate({
    method: "POST",
    path: `/notifications/${encodeURIComponent(id)}/read`,
    merchantId,
  });
}

/** Marks every notification of the person, for this merchant, read. */
export function postNotificationsReadAll(merchantId: string): Promise<AccountResult> {
  return mutate({ method: "POST", path: "/notifications/read-all", merchantId });
}

/** The merchant's pending invitations, newest first. */
export async function listInvitations(merchantId: string): Promise<PendingInvitation[]> {
  if (usePreviewFixtures) {
    return samplePendingInvitations;
  }
  return apiGet("/invitations", z.array(pendingInvitationSchema), { merchantId });
}

/** The pending invitations made for the signed-in person, across merchants. */
export async function listMyInvitations(): Promise<MyInvitation[]> {
  if (usePreviewFixtures) {
    return sampleMyInvitations;
  }
  return apiGet("/me/invitations", z.array(myInvitationSchema));
}

export async function getEvalRuns(merchantId: string): Promise<EvalRun[]> {
  if (usePreviewFixtures) {
    return sampleEvalRuns;
  }
  // The agents service and its evals arrive in a later phase; until then only a
  // 404 (no such route yet) is the empty state — anything else must surface.
  try {
    return await apiGet("/agents/evals", z.array(evalRunSchema), { merchantId });
  } catch (error) {
    if (error instanceof ApiError && error.status === HTTP_NOT_FOUND) {
      return [];
    }
    throw error;
  }
}
