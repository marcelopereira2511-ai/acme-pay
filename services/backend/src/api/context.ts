import type { FastifyRequest } from "fastify";
import type pg from "pg";
import { z } from "zod";
import type { Identity } from "../auth/identity.ts";
import { hasPermission, type Permission, type Role } from "../auth/roles.ts";
import { setMerchantScope, setUserScope, withTransaction } from "../db/tenant.ts";
import { forbidden, HttpError, notFound, unauthenticated } from "../shared/errors.ts";
import { CURRENT_TERMS_VERSION, TERMS_DOCUMENT } from "./legal.ts";

const MERCHANT_HEADER = "x-merchant-id";
const HTTP_BAD_REQUEST = 400;

declare module "fastify" {
  interface FastifyRequest {
    /** Set by the authentication hook on every /v1 route. */
    identity: Identity | undefined;
  }
}

/** A database transaction that row-level security has scoped to one user. */
export interface UserContext {
  readonly client: pg.PoolClient;
  readonly identity: Identity;
  readonly traceId: string;
}

/** A transaction scoped to one user acting inside one merchant. */
export interface MerchantContext extends UserContext {
  readonly merchantId: string;
  readonly role: Role;
  readonly isDemo: boolean;
}

interface MembershipRow {
  merchant_id: string;
  role: Role;
  is_demo: boolean;
  status: string;
}

function requireIdentity(request: FastifyRequest): Identity {
  if (request.identity === undefined) {
    throw unauthenticated();
  }
  return request.identity;
}

export async function withUserContext<Result>(
  pool: pg.Pool,
  request: FastifyRequest,
  work: (context: UserContext) => Promise<Result>,
): Promise<Result> {
  const identity = requireIdentity(request);
  return withTransaction(pool, async (client) => {
    await setUserScope(client, identity.userId);
    return work({ client, identity, traceId: request.id });
  });
}

function requestedMerchantId(request: FastifyRequest): string | undefined {
  const header = request.headers[MERCHANT_HEADER];
  if (header === undefined) {
    return undefined;
  }
  const parsed = z.uuid().safeParse(header);
  if (!parsed.success) {
    throw new HttpError(HTTP_BAD_REQUEST, "validation_error", `Invalid header: ${MERCHANT_HEADER}`);
  }
  return parsed.data;
}

/**
 * Picks the merchant the request acts on. The header only chooses among the
 * caller's own memberships: a merchant they do not belong to is reported as
 * not found, the same answer as for a merchant that does not exist.
 */
function selectMembership(
  memberships: readonly MembershipRow[],
  requested: string | undefined,
): MembershipRow {
  if (requested !== undefined) {
    const match = memberships.find((membership) => membership.merchant_id === requested);
    if (match === undefined) {
      throw notFound();
    }
    return match;
  }
  const [only, ...others] = memberships;
  if (only === undefined) {
    throw forbidden("no_membership", "This account does not belong to any merchant");
  }
  if (others.length > 0) {
    throw new HttpError(
      HTTP_BAD_REQUEST,
      "merchant_required",
      `Send the ${MERCHANT_HEADER} header to choose a merchant`,
    );
  }
  return only;
}

async function assertTermsAccepted(client: pg.PoolClient, userId: string): Promise<void> {
  const result = await client.query(
    "SELECT 1 FROM terms_acceptances WHERE user_id = $1 AND document = $2 AND version = $3",
    [userId, TERMS_DOCUMENT, CURRENT_TERMS_VERSION],
  );
  if (result.rowCount === 0) {
    throw forbidden("terms_not_accepted", "Accept the current Terms of Service to continue");
  }
}

/**
 * The entry point of every merchant-scoped route. Inside `work`, row-level
 * security limits every query to the selected merchant, and the role comes
 * from the memberships table, never from the token or the request body.
 */
export async function withMerchantContext<Result>(
  pool: pg.Pool,
  request: FastifyRequest,
  permission: Permission,
  work: (context: MerchantContext) => Promise<Result>,
): Promise<Result> {
  const requested = requestedMerchantId(request);
  return withUserContext(pool, request, async (userContext) => {
    const { client, identity } = userContext;
    await assertTermsAccepted(client, identity.userId);

    const memberships = await client.query<MembershipRow>(
      `SELECT memberships.merchant_id, memberships.role, merchants.is_demo, merchants.status
       FROM memberships
       JOIN merchants ON merchants.id = memberships.merchant_id
       WHERE memberships.user_id = $1`,
      [identity.userId],
    );
    const membership = selectMembership(memberships.rows, requested);
    if (membership.status !== "active") {
      throw forbidden("merchant_suspended", "This merchant is suspended");
    }
    if (!hasPermission(membership.role, permission)) {
      throw forbidden();
    }

    await setMerchantScope(client, membership.merchant_id);
    return work({
      ...userContext,
      merchantId: membership.merchant_id,
      role: membership.role,
      isDemo: membership.is_demo,
    });
  });
}
