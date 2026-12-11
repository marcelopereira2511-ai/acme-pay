import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { parseInput } from "../../shared/validation.ts";
import { withUserContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";
import { CURRENT_TERMS_VERSION, TERMS_DOCUMENT } from "../legal.ts";

const HTTP_NO_CONTENT = 204;

// Strict: an unknown field is an error, not something to ignore.
const acceptTermsSchema = z.strictObject({
  version: z.literal(CURRENT_TERMS_VERSION),
});

/** Routes about the caller, usable before a merchant is selected or the terms accepted. */
export function registerAccountRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.get("/me", async (request) =>
    withUserContext(deps.pool, request, async ({ client, identity }) => {
      const memberships = await client.query(
        `SELECT memberships.merchant_id, merchants.name AS merchant_name,
                memberships.role, merchants.is_demo
         FROM memberships
         JOIN merchants ON merchants.id = memberships.merchant_id
         WHERE memberships.user_id = $1
         ORDER BY merchants.name, memberships.merchant_id`,
        [identity.userId],
      );
      const accepted = await client.query(
        "SELECT 1 FROM terms_acceptances WHERE user_id = $1 AND document = $2 AND version = $3",
        [identity.userId, TERMS_DOCUMENT, CURRENT_TERMS_VERSION],
      );
      return {
        data: {
          user_id: identity.userId,
          assurance_level: identity.assuranceLevel,
          terms: {
            current_version: CURRENT_TERMS_VERSION,
            accepted: (accepted.rowCount ?? 0) > 0,
          },
          memberships: memberships.rows,
          // Invitations need the identity provider's admin key; without it the dashboard
          // says so instead of offering a form that can only answer 503.
          invitations_enabled: deps.identityAdmin !== undefined,
        },
      };
    }),
  );

  app.post("/terms/accept", async (request, reply) => {
    const body = parseInput(acceptTermsSchema, request.body);
    await withUserContext(deps.pool, request, async ({ client, identity }) => {
      await client.query(
        `INSERT INTO terms_acceptances (user_id, document, version)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, document, version) DO NOTHING`,
        [identity.userId, TERMS_DOCUMENT, body.version],
      );
    });
    return reply.code(HTTP_NO_CONTENT).send();
  });
}
