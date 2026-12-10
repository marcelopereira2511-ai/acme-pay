import type { FastifyRequest } from "fastify";
import type { LimitResolution } from "../shared/rate-limit.ts";

/**
 * Requests a minute per signed-in user. The numbers are what a merchant's own
 * server and a person using the dashboard stay well under; they are not a
 * measured capacity.
 *
 * There is deliberately no per-address limit here. The dashboard calls this API
 * from its own server, so every dashboard user arrives from one address and
 * would share one budget: a single person reloading pages would lock out every
 * other. Floods of anonymous requests are the cloud edge's job (ADR 0014).
 */
export interface ApiRateLimits {
  /** For any route not listed in `sensitive`. */
  readonly userPerMinute: number;
  /**
   * Routes that move money, call the provider or change who may do what get
   * their own, smaller budget, keyed "METHOD /full/route/pattern".
   */
  readonly sensitive: Readonly<Record<string, number>>;
}

export const API_RATE_LIMITS: ApiRateLimits = {
  userPerMinute: 120,
  sensitive: {
    "POST /v1/payments": 30,
    "POST /v1/payments/:paymentId/refresh": 30,
    "POST /v1/payments/:paymentId/refunds": 10,
    "PATCH /v1/team/:userId": 10,
    "DELETE /v1/team/:userId": 10,
    "POST /v1/terms/accept": 10,
    // A person makes one merchant: a few tries to get the name right is plenty.
    "POST /v1/merchants": 5,
    // An invitation sends an e-mail through the identity provider, which has its own small allowance.
    "POST /v1/invitations": 10,
    "DELETE /v1/invitations/:id": 10,
    "POST /v1/me/invitations/:id/accept": 10,
    "POST /v1/me/invitations/:id/decline": 10,
    // Each question is a call to a model, which costs money.
    "POST /v1/support/questions": 10,
    // A model call and a query: as dear as a support question.
    "POST /v1/reports/questions": 10,
    // A person's whole data, and the end of their account: a few a minute is plenty.
    "GET /v1/me/export": 5,
    "POST /v1/me/erasure": 3,
    // Each is a query over a merchant's whole history and a file of its money.
    "GET /v1/exports/payments.csv": 5,
    "GET /v1/exports/ledger.csv": 5,
    "GET /v1/exports/reconciliation.csv": 5,
    // Each is a hash lookup a person makes by hand; guessing is hopeless (80 bits), so this is
    // for the provider's sake and for noise, not the only barrier.
    "POST /v1/me/authenticator-recovery": 5,
    "POST /v1/me/recovery-codes": 5,
    // A person decides each finding by hand, one at a time.
    "POST /v1/reviews/:paymentId/acknowledge": 10,
    // Each send-back makes the worker ask the provider again; a person fixing a cause by hand does
    // not need more than a few a minute.
    "POST /v1/webhooks/inbox/:id/retry": 10,
    // An address that receives a merchant's payment events, and its secret: a person changes these
    // by hand, a few at a time. A test send and a resend make a request to a stranger's server.
    "POST /v1/webhook-endpoints": 10,
    "PATCH /v1/webhook-endpoints/:id": 20,
    "POST /v1/webhook-endpoints/:id/rotate-secret": 10,
    "DELETE /v1/webhook-endpoints/:id": 10,
    "POST /v1/webhook-endpoints/:id/test": 10,
    "POST /v1/webhook-deliveries/:id/resend": 20,
    // Sending money out of the balance, by hand and one at a time.
    "POST /v1/payouts": 10,
    // A person marks what they were told of as read, by hand.
    "POST /v1/notifications/read-all": 20,
    "POST /v1/notifications/:id/read": 60,
  },
};

const GENERAL_GROUP = "general";

/**
 * Who is counted and with what budget: the user, under the route's own budget
 * if it is sensitive and the general one otherwise.
 */
export function resolveUserLimit(
  request: FastifyRequest,
  userId: string,
  limits: ApiRateLimits,
): LimitResolution {
  // Fastify answers HEAD on every GET route by running its handler, so a HEAD
  // spends the budget of the GET it mirrors and cannot be a second budget.
  const method = request.method === "HEAD" ? "GET" : request.method;
  const route = `${method} ${request.routeOptions.url ?? ""}`;
  const sensitive = limits.sensitive[route];
  if (sensitive !== undefined) {
    return { key: `${userId}:${route}`, perMinute: sensitive };
  }
  return { key: `${userId}:${GENERAL_GROUP}`, perMinute: limits.userPerMinute };
}
