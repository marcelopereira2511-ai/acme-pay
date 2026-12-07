import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  canChangeRole,
  canRemoveMember,
  hasPermission,
  ROLES,
  type Role,
} from "../../auth/roles.ts";
import { assertRecentSecondFactor } from "../../auth/step-up.ts";
import { ALERT_MESSAGES } from "../../shared/alert-messages.ts";
import { forbidden, notFound } from "../../shared/errors.ts";
import { parseInput } from "../../shared/validation.ts";
import { type MerchantContext, withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";

const HTTP_NO_CONTENT = 204;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

const listQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  cursor: z.uuid().optional(),
});

const memberParamsSchema = z.strictObject({ userId: z.uuid() });

// Strict: a body that also carries `merchant_id` is rejected, not ignored.
const changeRoleSchema = z.strictObject({ role: z.enum(ROLES) });

interface MemberRow {
  user_id: string;
  role: Role;
  created_at: Date;
}

interface LockedPair {
  /** The caller's membership as it is now, which may differ from when the request started. */
  readonly actor: MemberRow;
  readonly target: MemberRow;
}

/**
 * Locks the caller's, the target's and every owner's membership, in one statement and
 * in the order of the user id, and reads them after the lock is held. Without this, two
 * owners demoting each other at the same time would each still see themselves as owner
 * and both would succeed, leaving the merchant with no owner. The owners are locked here
 * too because the database's last-owner trigger and an erasure lock all of them in that
 * order: taking only two and the others later could ask for a lock in the wrong order
 * and deadlock with them (three owners, one removing another's target while that one is
 * removed). One ordered statement means the requests queue instead.
 */
async function lockActorAndTarget(
  context: MerchantContext,
  targetUserId: string,
): Promise<LockedPair> {
  const actorUserId = context.identity.userId;
  const result = await context.client.query<MemberRow>(
    `SELECT user_id, role, created_at FROM memberships
     WHERE merchant_id = $1 AND (user_id = ANY($2::uuid[]) OR role = 'owner')
     ORDER BY user_id
     FOR UPDATE`,
    [context.merchantId, [actorUserId, targetUserId]],
  );
  const actor = result.rows.find((row) => row.user_id === actorUserId);
  const target = result.rows.find((row) => row.user_id === targetUserId);
  if (actor === undefined) {
    // The caller was removed from the merchant while the request was in flight.
    throw forbidden();
  }
  if (target === undefined) {
    throw notFound();
  }
  return { actor, target };
}

async function changeRole(
  context: MerchantContext,
  target: MemberRow,
  newRole: Role,
): Promise<MemberRow> {
  const updated = await context.client.query<MemberRow>(
    `UPDATE memberships SET role = $3
     WHERE merchant_id = $1 AND user_id = $2
     RETURNING user_id, role, created_at`,
    [context.merchantId, target.user_id, newRole],
  );
  // Written in the same transaction: there is no role change without its audit record.
  await context.client.query(
    `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, detail, trace_id)
     VALUES ($1, $2, 'team.role_changed', $3, $4, $5)`,
    [
      context.merchantId,
      context.identity.userId,
      target.user_id,
      JSON.stringify({ from: target.role, to: newRole }),
      context.traceId,
    ],
  );
  const member = updated.rows[0];
  if (member === undefined) {
    throw notFound();
  }
  return member;
}

async function removeMember(context: MerchantContext, target: MemberRow): Promise<void> {
  const deleted = await context.client.query(
    "DELETE FROM memberships WHERE merchant_id = $1 AND user_id = $2",
    [context.merchantId, target.user_id],
  );
  if (deleted.rowCount !== 1) {
    // The database's own policy refused it (or there was nothing to remove): nothing was
    // removed, so nothing is audited and nothing is said to have been done.
    throw forbidden();
  }
  // Written in the same transaction: there is no removal without its audit record.
  await context.client.query(
    `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, detail, trace_id)
     VALUES ($1, $2, 'team.member_removed', $3, $4, $5)`,
    [
      context.merchantId,
      context.identity.userId,
      target.user_id,
      JSON.stringify({ role: target.role }),
      context.traceId,
    ],
  );
}

export function registerTeamRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.get("/team", async (request) => {
    const query = parseInput(listQuerySchema, request.query);
    return withMerchantContext(deps.pool, request, "team:read", async (context) => {
      // Keyset pagination: one extra row tells whether there is a next page.
      const result = await context.client.query<MemberRow>(
        `SELECT user_id, role, created_at FROM memberships
         WHERE merchant_id = $1 AND ($2::uuid IS NULL OR user_id > $2::uuid)
         ORDER BY user_id
         LIMIT $3`,
        [context.merchantId, query.cursor ?? null, query.limit + 1],
      );
      const page = result.rows.slice(0, query.limit);
      const hasMore = result.rows.length > query.limit;
      return { data: page, next_cursor: hasMore ? (page.at(-1)?.user_id ?? null) : null };
    });
  });

  app.patch("/team/:userId", async (request) => {
    const params = parseInput(memberParamsSchema, request.params);
    const body = parseInput(changeRoleSchema, request.body);
    const changed = await withMerchantContext(
      deps.pool,
      request,
      "team:manage",
      async (context) => {
        if (context.isDemo) {
          throw forbidden("demo_read_only", "The demo merchant is read-only for this action");
        }
        assertRecentSecondFactor(context.identity, deps.now(), deps.stepUpMaxAgeSeconds);

        const { actor, target } = await lockActorAndTarget(context, params.userId);
        // Decided on the roles read under the lock, not on the ones the request started with.
        const isAllowed =
          hasPermission(actor.role, "team:manage") &&
          canChangeRole({
            actorRole: actor.role,
            isSelf: target.user_id === actor.user_id,
            currentRole: target.role,
            newRole: body.role,
          });
        if (!isAllowed) {
          throw forbidden();
        }
        return { data: await changeRole(context, target, body.role) };
      },
    );
    // After the commit, so the alert never fires for a change that was rolled back.
    // The new role only: who was changed is in the merchant's audit log, not here.
    request.log.info({ new_role: body.role }, ALERT_MESSAGES.roleChanged);
    return changed;
  });

  app.delete("/team/:userId", async (request, reply) => {
    const params = parseInput(memberParamsSchema, request.params);
    const removedRole = await withMerchantContext(
      deps.pool,
      request,
      "team:manage",
      async (context) => {
        if (context.isDemo) {
          throw forbidden("demo_read_only", "The demo merchant is read-only for this action");
        }
        assertRecentSecondFactor(context.identity, deps.now(), deps.stepUpMaxAgeSeconds);

        // The same lock as a role change: two owners removing each other at the same
        // moment queue, and the second finds that it has already been removed.
        const { actor, target } = await lockActorAndTarget(context, params.userId);
        const isAllowed =
          hasPermission(actor.role, "team:manage") &&
          canRemoveMember({
            actorRole: actor.role,
            isSelf: target.user_id === actor.user_id,
            targetRole: target.role,
          });
        if (!isAllowed) {
          throw forbidden();
        }
        await removeMember(context, target);
        return target.role;
      },
    );
    // After the commit, so the alert never fires for a removal that was rolled back. The
    // role only: who was removed is in the merchant's audit log, not here.
    request.log.info({ removed_role: removedRole }, ALERT_MESSAGES.memberRemoved);
    return reply.code(HTTP_NO_CONTENT).send();
  });
}
