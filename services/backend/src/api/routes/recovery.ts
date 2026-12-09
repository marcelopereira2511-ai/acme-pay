import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { auditInEachMerchant } from "../../accounts/audit-person.ts";
import { IdentityAdminError } from "../../auth/identity-admin.ts";
import {
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
} from "../../auth/recovery-codes.ts";
import { assertRecentPassword, assertRecentSecondFactor } from "../../auth/step-up.ts";
import { forbidden, HttpError } from "../../shared/errors.ts";
import { parseInput } from "../../shared/validation.ts";
import { requireIdentity, withUserContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";

const HTTP_CREATED = 201;
const HTTP_NO_CONTENT = 204;
const HTTP_BAD_GATEWAY = 502;
const HTTP_UNAVAILABLE = 503;
// A code is 19 characters as shown. Room for spaces a person types, and nothing like a paragraph.
const MAX_TYPED_CODE_LENGTH = 64;
// Seed 1: the account lock of context.ts takes seed 0, so the two never wait for each other.
const CODES_LOCK = "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 1))";

// Strict and empty: the person is the token's. A body that names anyone is an error.
const noBodySchema = z.strictObject({});
const recoverSchema = z.strictObject({ code: z.string().max(MAX_TYPED_CODE_LENGTH) });

function invalidCode(): HttpError {
  return forbidden("recovery_code_invalid", "That recovery code did not work");
}

/**
 * Recovery of the authenticator app (ADR 0036). The codes are made while the person still has
 * the app (a recent second factor), shown once and kept as hashes. When the phone is lost, one
 * of them, together with a password verified in the last few minutes, has the identity provider's
 * second factor removed, so the dashboard asks the person to set a new one up. Both are about the token's own
 * user, need no merchant and no accepted terms.
 */
export function registerRecoveryRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.get("/me/recovery-codes", async (request) =>
    withUserContext(deps.pool, request, async ({ client, identity }) => {
      const result = await client.query<{ remaining: number; created_at: Date | null }>(
        `SELECT count(*) FILTER (WHERE used_at IS NULL)::int AS remaining,
                min(created_at) AS created_at
         FROM recovery_codes WHERE user_id = $1`,
        [identity.userId],
      );
      const row = result.rows[0];
      return {
        data: {
          remaining: row?.remaining ?? 0,
          created_at: row?.created_at?.toISOString() ?? null,
        },
      };
    }),
  );

  app.post("/me/recovery-codes", async (request, reply) => {
    parseInput(noBodySchema, request.body ?? {});
    assertRecentSecondFactor(requireIdentity(request), deps.now(), deps.stepUpMaxAgeSeconds);
    const codes = generateRecoveryCodes();
    await withUserContext(deps.pool, request, async ({ client, identity, traceId }) => {
      // Two requests at once would each remove the old set and write a new one, and leave twenty.
      await client.query(CODES_LOCK, [identity.userId]);
      await client.query("DELETE FROM recovery_codes WHERE user_id = $1", [identity.userId]);
      await client.query(
        "INSERT INTO recovery_codes (user_id, code_hash) SELECT $1, unnest($2::text[])",
        [
          identity.userId,
          codes.map((code) => hashRecoveryCode(identity.userId, code.replaceAll("-", ""))),
        ],
      );
      await auditInEachMerchant(client, identity.userId, "account.recovery_codes_created", traceId);
    });
    // Shown once and never kept in the clear. `no-store` is the server's default for every answer.
    return reply.code(HTTP_CREATED).send({ data: { codes } });
  });

  app.post("/me/authenticator-recovery", async (request, reply) => {
    const input = parseInput(recoverSchema, request.body);
    const caller = requireIdentity(request);
    // First the cheap checks, in the order of what they cost an attacker: a password verified
    // a moment ago, then a deployment that can do it at all. Only then is a code looked at.
    assertRecentPassword(caller, deps.now(), deps.stepUpMaxAgeSeconds);
    const admin = deps.identityAdmin;
    if (admin === undefined) {
      throw new HttpError(
        HTTP_UNAVAILABLE,
        "recovery_unavailable",
        "Authenticator recovery is not available right now",
      );
    }
    const code = normalizeRecoveryCode(input.code);
    if (code === undefined) {
      throw invalidCode();
    }

    await withUserContext(deps.pool, request, async ({ client, identity, traceId }) => {
      // The same lock as making a set, taken first by both, so the two cannot each hold rows the
      // other wants to delete (a deadlock) and a spend never runs against a set half replaced.
      await client.query(CODES_LOCK, [identity.userId]);
      // The claim is one statement and takes the code's row, so two requests with the same code
      // queue, and the second finds it spent (or gone, with the rest) when the first commits.
      const claimed = await client.query(
        `UPDATE recovery_codes SET used_at = now()
         WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
         RETURNING id`,
        [identity.userId, hashRecoveryCode(identity.userId, code)],
      );
      if ((claimed.rowCount ?? 0) === 0) {
        request.log.warn("a recovery code was refused");
        throw invalidCode();
      }
      // Inside the transaction, so a provider that fails leaves the code unspent and the person
      // can try again. If the commit fails after the provider has answered, the authenticator is
      // gone and the code is not: the person sets a new app up and gets new codes, which replace it.
      try {
        await admin.removeAuthenticators(identity.userId);
      } catch (error) {
        const known = error instanceof IdentityAdminError ? error : undefined;
        request.log.error(
          { reason: known?.message, status: known?.status },
          "the identity provider could not remove the authenticators",
        );
        throw new HttpError(
          HTTP_BAD_GATEWAY,
          "identity_provider_unavailable",
          "The authenticator could not be removed right now. Try again in a moment.",
        );
      }
      // The old codes belonged to the old app: the new one gets a set of its own.
      await client.query("DELETE FROM recovery_codes WHERE user_id = $1", [identity.userId]);
      await auditInEachMerchant(
        client,
        identity.userId,
        "account.authenticator_recovered",
        traceId,
      );
    });
    request.log.info("an authenticator was recovered with a recovery code");
    return reply.code(HTTP_NO_CONTENT).send();
  });
}
