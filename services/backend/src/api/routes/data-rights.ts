import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { eraseAccountData } from "../../accounts/erase.ts";
import { collectExport } from "../../accounts/export.ts";
import { IdentityAdminError } from "../../auth/identity-admin.ts";
import { assertRecentSecondFactor } from "../../auth/step-up.ts";
import { ALERT_MESSAGES } from "../../shared/alert-messages.ts";
import { HttpError } from "../../shared/errors.ts";
import { parseInput } from "../../shared/validation.ts";
import { requireIdentity, withUserContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";

const HTTP_NO_CONTENT = 204;
const HTTP_BAD_GATEWAY = 502;
const HTTP_SERVICE_UNAVAILABLE = 503;

// Strict and empty: the person is the token's. A body that names anyone is an error.
const noBodySchema = z.strictObject({});

/**
 * The rights of the person (ADR 0017): a copy of their data, and its erasure.
 * Both are about the caller alone, need no merchant and no accepted terms, and
 * both need a second factor verified a few minutes ago. The cheap checks run
 * before the database is opened.
 */
export function registerDataRightsRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.get("/me/export", async (request) => {
    assertRecentSecondFactor(requireIdentity(request), deps.now(), deps.stepUpMaxAgeSeconds);
    const data = await withUserContext(deps.pool, request, ({ client, identity }) =>
      collectExport(client, identity.userId, deps.now()),
    );
    // Never kept by a cache between the API and the person: every response of
    // this server that sets no cache policy of its own gets `no-store` (shared/server.ts),
    // and a test holds this route to it.
    return { data };
  });

  app.post("/me/erasure", async (request, reply) => {
    parseInput(noBodySchema, request.body ?? {});
    const caller = requireIdentity(request);
    assertRecentSecondFactor(caller, deps.now(), deps.stepUpMaxAgeSeconds);
    const admin = deps.identityAdmin;
    if (admin === undefined) {
      // Not "done": a person must not be told the account is gone while the login is not.
      throw new HttpError(
        HTTP_SERVICE_UNAVAILABLE,
        "erasure_unavailable",
        "Account deletion is not available right now",
      );
    }

    // The database first, committed; the identity provider second. The other way
    // round, a failure in between would leave linked data and a person who can no
    // longer sign in to ask again. `erasing`: a second call must get through.
    const counts = await withUserContext(
      deps.pool,
      request,
      ({ client, identity, traceId }) => eraseAccountData(client, identity.userId, traceId),
      { erasing: true },
    );
    try {
      await admin.deleteUser(caller.userId);
    } catch (error) {
      // A fixed sentence and a status: never what the provider said, never the key.
      const known = error instanceof IdentityAdminError ? error : undefined;
      request.log.error(
        { reason: known?.message, status: known?.status, ...counts },
        "account data erased but the identity provider could not delete the login",
      );
      throw new HttpError(
        HTTP_BAD_GATEWAY,
        "identity_deletion_failed",
        "Your data was removed, but your sign-in could not be deleted yet. Try again.",
      );
    }
    request.log.info(counts, ALERT_MESSAGES.accountErased);
    return reply.code(HTTP_NO_CONTENT).send();
  });
}
