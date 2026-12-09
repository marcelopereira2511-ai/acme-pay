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

export function requireIdentity(request: FastifyRequest): Identity {
  if (request.identity === undefined) {
    throw unauthenticated();
  }
  return request.identity;
}

export interface UserContextOptions {
  /**
   * This request is the erasure of the account. It lets the token of an erased
   * account through (a call that stopped before the identity provider was
   * reached must be possible to repeat), and it holds the person's lock
   * exclusively, so no other request of theirs is half way through while it runs.
   */
  readonly erasing?: boolean;
}

const HTTP_UNAUTHORIZED = 401;

/**
 * A token stays valid until it expires, which can be after its user was erased
 * and deleted at the identity provider. Without this check it could write the
 * person back in (accept the terms again, say). It is a 401 like any bad token,
 * with a code of its own so the dashboard can tell the person whose erasure
 * stopped half way that there is something left to finish. Only the holder of a
 * signed token for that very account ever sees it.
 */
async function assertNotErased(client: pg.PoolClient, userId: string): Promise<void> {
  const erased = await client.query("SELECT 1 FROM erased_accounts WHERE user_id = $1", [userId]);
  if ((erased.rowCount ?? 0) > 0) {
    throw new HttpError(HTTP_UNAUTHORIZED, "account_erased", "Authentication required");
  }
}

/**
 * Every request of a person takes their lock shared, and the erasure takes it
 * exclusively. Without it, a request could pass the check above just before the
 * erasure commits and then write a row for an account that has just been erased:
 * the check is a read, and a read does not stop a commit. With it, such a
 * request finishes first and the erasure then removes what it wrote, or the
 * erasure finishes first and the request finds the marker and is refused. Held
 * to the end of the transaction, and never across the call to the identity provider: but for
 * spending a recovery code, which makes that call inside its transaction so a provider that fails
 * leaves the code unspent (ADR 0036), and so holds this lock, shared, for as long as the call takes.
 */
async function lockAccount(
  client: pg.PoolClient,
  userId: string,
  mode: "shared" | "exclusive",
): Promise<void> {
  const sql =
    mode === "shared"
      ? "SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, 0))"
      : "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))";
  await client.query(sql, [userId]);
}

export async function withUserContext<Result>(
  pool: pg.Pool,
  request: FastifyRequest,
  work: (context: UserContext) => Promise<Result>,
  options: UserContextOptions = {},
): Promise<Result> {
  const identity = requireIdentity(request);
  return withTransaction(pool, async (client) => {
    await setUserScope(client, identity.userId);
    if (options.erasing === true) {
      await lockAccount(client, identity.userId, "exclusive");
    } else {
      await lockAccount(client, identity.userId, "shared");
      await assertNotErased(client, identity.userId);
    }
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

export async function assertTermsAccepted(client: pg.PoolClient, userId: string): Promise<void> {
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
