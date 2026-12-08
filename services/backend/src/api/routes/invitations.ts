import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AlreadyRegisteredError } from "../../auth/identity-admin.ts";
import { canInviteRole, ROLES } from "../../auth/roles.ts";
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
const HTTP_BAD_GATEWAY = 502;
const HTTP_UNAVAILABLE = 503;
const MAX_EMAIL_LENGTH = 254;
const MAX_LISTED = 100;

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

/** What it takes to invite, decided on the role read in this transaction. */
function assertMayInvite(
  context: MerchantContext,
  role: (typeof ROLES)[number],
  deps: ApiDependencies,
): void {
  if (context.isDemo) {
    throw forbidden("demo_read_only", "The demo merchant is read-only for this action");
  }
  assertRecentSecondFactor(context.identity, deps.now(), deps.stepUpMaxAgeSeconds);
  if (!canInviteRole(context.role, role)) {
    throw forbidden();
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

/**
 * Invitations to a merchant (ADR 0034). The staff side (invite, list, revoke) needs `team:manage`
 * or `team:read` and, for what changes who may do what, a recent second factor; the person's own
 * side (see, accept, decline) is about the token's own user and needs no merchant.
 */
export function registerInvitationRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.post("/invitations", async (request, reply) => {
    const input = parseInput(inviteSchema, request.body);

    // First, who may: nobody who may not is allowed to cost the identity provider a call.
    await withMerchantContext(deps.pool, request, "team:manage", async (context) => {
      assertMayInvite(context, input.role, deps);
    });
    const identityAdmin = deps.identityAdmin;
    if (identityAdmin === undefined) {
      throw new HttpError(
        HTTP_UNAVAILABLE,
        "invitations_unavailable",
        "Invitations are not enabled",
      );
    }
    // Not inside a transaction: nothing of the database is held while the provider answers.
    let invitedUserId: string;
    try {
      ({ userId: invitedUserId } = await identityAdmin.inviteUser(
        input.email,
        `${deps.publicWebUrl}/auth/callback`,
      ));
    } catch (error) {
      if (error instanceof AlreadyRegisteredError) {
        throw new HttpError(
          HTTP_CONFLICT,
          "already_registered",
          "This address already has an account",
        );
      }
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

    // Then the record, with the roles read again: they may have changed meanwhile.
    const created = await withMerchantContext(
      deps.pool,
      request,
      "team:manage",
      async (context) => {
        assertMayInvite(context, input.role, deps);
        const member = await context.client.query(
          "SELECT 1 FROM memberships WHERE merchant_id = $1 AND user_id = $2",
          [context.merchantId, invitedUserId],
        );
        if ((member.rowCount ?? 0) > 0) {
          throw new HttpError(HTTP_CONFLICT, "already_a_member", "This person is a member already");
        }
        // One that has run out still holds the place; a live one is refused below.
        await context.client.query(
          `UPDATE invitations SET revoked_at = now()
         WHERE merchant_id = $1 AND invited_user_id = $2 AND ${UNRESOLVED} AND expires_at <= now()`,
          [context.merchantId, invitedUserId],
        );
        let row: { id: string; role: string; created_at: Date; expires_at: Date } | undefined;
        try {
          const result = await context.client.query(
            `INSERT INTO invitations (merchant_id, invited_user_id, role, invited_by)
           VALUES ($1, $2, $3, $4)
           RETURNING id, role, created_at, expires_at`,
            [context.merchantId, invitedUserId, input.role, context.identity.userId],
          );
          row = result.rows[0];
        } catch (error) {
          if (codeOf(error) === UNIQUE_VIOLATION && constraintOf(error) === ONE_UNRESOLVED_INDEX) {
            throw new HttpError(HTTP_CONFLICT, "already_invited", "This person is invited already");
          }
          throw error;
        }
        if (row === undefined) {
          throw new Error("the invitation was not written");
        }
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
        return row;
      },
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
        throw forbidden("demo_read_only", "The demo merchant is read-only for this action");
      }
      assertRecentSecondFactor(context.identity, deps.now(), deps.stepUpMaxAgeSeconds);
      const revoked = await context.client.query<{ invited_user_id: string }>(
        `UPDATE invitations SET revoked_at = now()
         WHERE id = $1 AND merchant_id = $2 AND ${UNRESOLVED}
         RETURNING invited_user_id`,
        [params.id, context.merchantId],
      );
      const row = revoked.rows[0];
      if (row === undefined) {
        throw notFound();
      }
      await context.client.query(
        `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, detail, trace_id)
         VALUES ($1, $2, 'team.invitation_revoked', $3, '{}', $4)`,
        [context.merchantId, context.identity.userId, row.invited_user_id, context.traceId],
      );
    });
    return reply.code(HTTP_NO_CONTENT).send();
  });

  app.get("/me/invitations", async (request) =>
    withUserContext(deps.pool, request, async ({ client, identity }) => {
      const result = await client.query(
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
        const row = result.rows[0];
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
          throw new HttpError(HTTP_GONE, "invitation_closed", "This invitation is no longer open");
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
      const found = await client.query<{ open: boolean }>(
        `SELECT (${UNRESOLVED} AND expires_at > now()) AS open FROM invitations
         WHERE id = $1 AND invited_user_id = $2`,
        [params.id, identity.userId],
      );
      const row = found.rows[0];
      if (row === undefined) {
        throw notFound();
      }
      if (!row.open) {
        throw new HttpError(HTTP_GONE, "invitation_closed", "This invitation is no longer open");
      }
      await client.query(
        `UPDATE invitations SET declined_at = now()
         WHERE id = $1 AND invited_user_id = $2 AND ${UNRESOLVED}`,
        [params.id, identity.userId],
      );
    });
    return reply.code(HTTP_NO_CONTENT).send();
  });
}
