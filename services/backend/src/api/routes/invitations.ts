import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AlreadyRegisteredError, type IdentityAdmin } from "../../auth/identity-admin.ts";
import { canInviteRole, ROLES, type Role } from "../../auth/roles.ts";
import { assertRecentSecondFactor } from "../../auth/step-up.ts";
import { forbidden, HttpError, notFound } from "../../shared/errors.ts";
import { parseInput } from "../../shared/validation.ts";
import {
  assertTermsAccepted,
  type MerchantContext,
  withMerchantContext,
  withUserContext,
} from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";

const HTTP_CREATED = 201;
const HTTP_NO_CONTENT = 204;
const HTTP_CONFLICT = 409;
const HTTP_GONE = 410;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_BAD_GATEWAY = 502;
const HTTP_UNAVAILABLE = 503;
const MAX_EMAIL_LENGTH = 254;
const MAX_LISTED = 100;

/**
 * Invitations one merchant may send in a day. Each one is an e-mail from the identity provider,
 * whose allowance is shared with every password recovery and every second-factor message of the
 * project: a merchant's staff must not be able to use it up, or to learn which addresses have
 * accounts by asking without end.
 */
export const INVITATIONS_PER_MERCHANT_PER_DAY = 20;

// The database's own codes (migration 0013): a closed or run-out invitation, one that is not the
// caller's, and a person who is a member already.
const CLOSED = "AI410";
const NOT_FOUND = "AI404";
const ALREADY_A_MEMBER = "AM409";
const ONE_UNRESOLVED_INDEX = "invitations_one_unresolved";
const UNIQUE_VIOLATION = "23505";

// Strict: the invited person, the merchant and who is inviting are never the caller's to say.
const inviteSchema = z.strictObject({
  email: z.string().trim().toLowerCase().max(MAX_EMAIL_LENGTH).pipe(z.email()),
  role: z.enum(ROLES),
});
const idParamsSchema = z.strictObject({ id: z.uuid() });

interface PendingRow {
  id: string;
  role: string;
  invited_by: string;
  created_at: Date;
  expires_at: Date;
}

interface CreatedRow {
  id: string;
  role: string;
  created_at: Date;
  expires_at: Date;
}

interface MineRow {
  id: string;
  merchant_name: string;
  role: string;
  created_at: Date;
  expires_at: Date;
}

const UNRESOLVED = "accepted_at IS NULL AND declined_at IS NULL AND revoked_at IS NULL";

function codeOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
}

function constraintOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "constraint" in error
    ? String(error.constraint)
    : undefined;
}

function closed(): HttpError {
  return new HttpError(HTTP_GONE, "invitation_closed", "This invitation is no longer open");
}

function demoReadOnly(): HttpError {
  return forbidden("demo_read_only", "The demo merchant is read-only for this action");
}

/** What it takes to invite, decided on the role read in this transaction. */
function assertMayInvite(context: MerchantContext, role: Role, deps: ApiDependencies): void {
  if (context.isDemo) {
    throw demoReadOnly();
  }
  assertRecentSecondFactor(context.identity, deps.now(), deps.stepUpMaxAgeSeconds);
  if (!canInviteRole(context.role, role)) {
    throw forbidden();
  }
}

/** Refuses once the merchant has sent its day's invitations, before the provider is asked anything. */
async function assertUnderDailyLimit(context: MerchantContext): Promise<void> {
  const sent = await context.client.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM audit_log
     WHERE merchant_id = $1 AND action = 'team.invitation_created'
       AND occurred_at > now() - interval '1 day'`,
    [context.merchantId],
  );
  if ((sent.rows[0]?.n ?? 0) >= INVITATIONS_PER_MERCHANT_PER_DAY) {
    throw new HttpError(
      HTTP_TOO_MANY_REQUESTS,
      "invitation_limit",
      "This merchant has sent its invitations for today. Try again tomorrow.",
    );
  }
}

/** Has the identity provider make the account and send its invitation; gives back the account's id. */
async function inviteAtProvider(
  identityAdmin: IdentityAdmin | undefined,
  email: string,
  redirectTo: string,
  request: FastifyRequest,
): Promise<string> {
  if (identityAdmin === undefined) {
    throw new HttpError(HTTP_UNAVAILABLE, "invitations_unavailable", "Invitations are not enabled");
  }
  try {
    return (await identityAdmin.inviteUser(email, redirectTo)).userId;
  } catch (error) {
    if (error instanceof AlreadyRegisteredError) {
      throw new HttpError(
        HTTP_CONFLICT,
        "already_registered",
        "This address already has an account",
      );
    }
    // The error's name only: what the provider said can carry the address.
    request.log.warn(
      { err_name: error instanceof Error ? error.name : "?" },
      "an invitation could not be sent",
    );
    throw new HttpError(
      HTTP_BAD_GATEWAY,
      "identity_provider_unavailable",
      "The invitation could not be sent",
    );
  }
}

/** Writes the invitation and its audit entry, in one transaction, with the roles read again. */
async function recordInvitation(
  context: MerchantContext,
  input: z.infer<typeof inviteSchema>,
  invitedUserId: string,
  deps: ApiDependencies,
): Promise<CreatedRow> {
  assertMayInvite(context, input.role, deps);
  const member = await context.client.query(
    "SELECT 1 FROM memberships WHERE merchant_id = $1 AND user_id = $2",
    [context.merchantId, invitedUserId],
  );
  if ((member.rowCount ?? 0) > 0) {
    throw new HttpError(HTTP_CONFLICT, "already_a_member", "This person is a member already");
  }
  // One that has run out still holds the place; a live one is refused by the index below.
  await context.client.query(
    `UPDATE invitations SET revoked_at = now()
     WHERE merchant_id = $1 AND invited_user_id = $2 AND ${UNRESOLVED} AND expires_at <= now()`,
    [context.merchantId, invitedUserId],
  );
  const created = await insertInvitation(context, input.role, invitedUserId);
  // In the same transaction: no invitation without its audit record.
  await context.client.query(
    `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, detail, trace_id)
     VALUES ($1, $2, 'team.invitation_created', $3, $4, $5)`,
    [
      context.merchantId,
      context.identity.userId,
      invitedUserId,
      JSON.stringify({ role: input.role }),
      context.traceId,
    ],
  );
  return created;
}

async function insertInvitation(
  context: MerchantContext,
  role: Role,
  invitedUserId: string,
): Promise<CreatedRow> {
  try {
    const result = await context.client.query<CreatedRow>(
      `INSERT INTO invitations (merchant_id, invited_user_id, role, invited_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id, role, created_at, expires_at`,
      [context.merchantId, invitedUserId, role, context.identity.userId],
    );
    const [row] = result.rows;
    if (row === undefined) {
      throw new Error("the invitation was not written");
    }
    return row;
  } catch (error) {
    if (codeOf(error) === UNIQUE_VIOLATION && constraintOf(error) === ONE_UNRESOLVED_INDEX) {
      throw new HttpError(HTTP_CONFLICT, "already_invited", "This person is invited already");
    }
    throw error;
  }
}

function toPending(row: PendingRow) {
  return {
    id: row.id,
    role: row.role,
    invited_by: row.invited_by,
    created_at: row.created_at.toISOString(),
    expires_at: row.expires_at.toISOString(),
  };
}

function registerStaffRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.post("/invitations", async (request, reply) => {
    const input = parseInput(inviteSchema, request.body);

    // First, who may and whether the day's limit is spent: nobody who may not, and no merchant past
    // its limit, is allowed to cost the identity provider a call.
    await withMerchantContext(deps.pool, request, "team:manage", async (context) => {
      assertMayInvite(context, input.role, deps);
      await assertUnderDailyLimit(context);
    });
    // Not inside a transaction: nothing of the database is held while the provider answers.
    const invitedUserId = await inviteAtProvider(
      deps.identityAdmin,
      input.email,
      `${deps.publicWebUrl}/auth/callback`,
      request,
    );
    const created = await withMerchantContext(deps.pool, request, "team:manage", (context) =>
      recordInvitation(context, input, invitedUserId, deps),
    );
    return reply.code(HTTP_CREATED).send({
      data: {
        id: created.id,
        role: created.role,
        created_at: created.created_at.toISOString(),
        expires_at: created.expires_at.toISOString(),
      },
    });
  });

  app.get("/invitations", async (request) =>
    withMerchantContext(deps.pool, request, "team:read", async (context) => {
      const result = await context.client.query<PendingRow>(
        `SELECT id, role, invited_by, created_at, expires_at FROM invitations
         WHERE merchant_id = $1 AND ${UNRESOLVED} AND expires_at > now()
         ORDER BY created_at DESC, id DESC
         LIMIT $2`,
        [context.merchantId, MAX_LISTED],
      );
      return { data: result.rows.map(toPending) };
    }),
  );

  app.delete("/invitations/:id", async (request, reply) => {
    const params = parseInput(idParamsSchema, request.params);
    await withMerchantContext(deps.pool, request, "team:manage", async (context) => {
      if (context.isDemo) {
        throw demoReadOnly();
      }
      assertRecentSecondFactor(context.identity, deps.now(), deps.stepUpMaxAgeSeconds);
      // The one who made an owner invitation, or any owner, is who may take it back: an admin
      // could not have made it (the database's revoke policy says the same).
      const revoked = await context.client.query<{ invited_user_id: string; role: string }>(
        `UPDATE invitations SET revoked_at = now()
         WHERE id = $1 AND merchant_id = $2 AND ${UNRESOLVED}
           AND (role <> 'owner' OR $3 = 'owner')
         RETURNING invited_user_id, role`,
        [params.id, context.merchantId, context.role],
      );
      const [row] = revoked.rows;
      if (row === undefined) {
        const exists = await context.client.query(
          `SELECT 1 FROM invitations WHERE id = $1 AND merchant_id = $2 AND ${UNRESOLVED} AND role = 'owner'`,
          [params.id, context.merchantId],
        );
        throw (exists.rowCount ?? 0) > 0 ? forbidden() : notFound();
      }
      await context.client.query(
        `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, detail, trace_id)
         VALUES ($1, $2, 'team.invitation_revoked', $3, '{}', $4)`,
        [context.merchantId, context.identity.userId, row.invited_user_id, context.traceId],
      );
    });
    return reply.code(HTTP_NO_CONTENT).send();
  });
}

function registerPersonRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.get("/me/invitations", async (request) =>
    withUserContext(deps.pool, request, async ({ client, identity }) => {
      const result = await client.query<MineRow>(
        `SELECT invitations.id, merchants.name AS merchant_name, invitations.role,
                invitations.created_at, invitations.expires_at
         FROM invitations
         JOIN merchants ON merchants.id = invitations.merchant_id
         WHERE invitations.invited_user_id = $1
           AND invitations.accepted_at IS NULL AND invitations.declined_at IS NULL
           AND invitations.revoked_at IS NULL AND invitations.expires_at > now()
         ORDER BY invitations.created_at DESC, invitations.id DESC
         LIMIT $2`,
        [identity.userId, MAX_LISTED],
      );
      return {
        data: result.rows.map((row) => ({
          id: row.id,
          merchant_name: row.merchant_name,
          role: row.role,
          created_at: row.created_at.toISOString(),
          expires_at: row.expires_at.toISOString(),
        })),
      };
    }),
  );

  app.post("/me/invitations/:id/accept", async (request) => {
    const params = parseInput(idParamsSchema, request.params);
    return withUserContext(deps.pool, request, async ({ client, identity, traceId }) => {
      await assertTermsAccepted(client, identity.userId);
      try {
        const result = await client.query<{ out_merchant_id: string; out_role: string }>(
          "SELECT out_merchant_id, out_role FROM accept_invitation($1, $2)",
          [params.id, traceId],
        );
        const [row] = result.rows;
        if (row === undefined) {
          throw new Error("accept_invitation returned no row");
        }
        return { data: { merchant_id: row.out_merchant_id, role: row.out_role } };
      } catch (error) {
        const code = codeOf(error);
        if (code === NOT_FOUND) {
          throw notFound();
        }
        if (code === CLOSED) {
          throw closed();
        }
        if (code === ALREADY_A_MEMBER) {
          throw new HttpError(HTTP_CONFLICT, "already_a_member", "You are a member already");
        }
        throw error;
      }
    });
  });

  app.post("/me/invitations/:id/decline", async (request, reply) => {
    const params = parseInput(idParamsSchema, request.params);
    await withUserContext(deps.pool, request, async ({ client, identity }) => {
      // One statement: an answer that comes in between cannot be reported as declined.
      const declined = await client.query(
        `UPDATE invitations SET declined_at = now()
         WHERE id = $1 AND invited_user_id = $2 AND ${UNRESOLVED} AND expires_at > now()
         RETURNING id`,
        [params.id, identity.userId],
      );
      if ((declined.rowCount ?? 0) > 0) {
        return;
      }
      const exists = await client.query(
        "SELECT 1 FROM invitations WHERE id = $1 AND invited_user_id = $2",
        [params.id, identity.userId],
      );
      throw (exists.rowCount ?? 0) > 0 ? closed() : notFound();
    });
    return reply.code(HTTP_NO_CONTENT).send();
  });
}

/**
 * Invitations to a merchant (ADR 0034). The staff side (invite, list, revoke) needs `team:manage`
 * or `team:read` and, for what changes who may do what, a recent second factor; the person's own
 * side (see, accept, decline) is about the token's own user and needs no merchant.
 */
export function registerInvitationRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  registerStaffRoutes(app, deps);
  registerPersonRoutes(app, deps);
}
