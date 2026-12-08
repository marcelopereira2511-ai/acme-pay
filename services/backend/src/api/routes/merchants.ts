import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HttpError } from "../../shared/errors.ts";
import { parseInput } from "../../shared/validation.ts";
import { withUserContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";
import { CURRENT_TERMS_VERSION, TERMS_DOCUMENT } from "../legal.ts";

const HTTP_CREATED = 201;
const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;
const MAX_NAME_LENGTH = 200;
const UNIQUE_VIOLATION = "23505";

const LAST_CONTROL_CODE = 0x1f;
const DELETE_CODE = 0x7f;

function hasControlCharacter(text: string): boolean {
  return [...text].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code <= LAST_CONTROL_CODE || code === DELETE_CODE;
  });
}

// Strict: the owner, the status and whether it is a demo are never the caller's to say.
const createSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(MAX_NAME_LENGTH)
    .refine((name) => !hasControlCharacter(name), "a control character"),
});

/**
 * Routes about merchants as a whole, which need a person and no merchant yet. Making one is
 * the database function `create_first_merchant` (migration 0012), the only way the API's role
 * can add a merchant: it decides who the owner is from the request's own person, never from
 * the body, and refuses a person who already belongs to one.
 */
export function registerMerchantCreationRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.post("/merchants", async (request, reply) => {
    const input = parseInput(createSchema, request.body);
    const created = await withUserContext(
      deps.pool,
      request,
      async ({ client, identity, traceId }) => {
        const accepted = await client.query(
          "SELECT 1 FROM terms_acceptances WHERE user_id = $1 AND document = $2 AND version = $3",
          [identity.userId, TERMS_DOCUMENT, CURRENT_TERMS_VERSION],
        );
        if (accepted.rowCount === 0) {
          throw new HttpError(
            HTTP_FORBIDDEN,
            "terms_not_accepted",
            "Accept the current Terms of Service to continue",
          );
        }
        try {
          const result = await client.query<{ id: string }>(
            "SELECT create_first_merchant($1, $2) AS id",
            [input.name, traceId],
          );
          return result.rows[0]?.id;
        } catch (error) {
          if ((error as { code?: string }).code === UNIQUE_VIOLATION) {
            throw new HttpError(
              HTTP_CONFLICT,
              "already_a_member",
              "This account already belongs to a merchant",
            );
          }
          throw error;
        }
      },
    );
    if (created === undefined) {
      throw new Error("the merchant was not created");
    }
    return reply.code(HTTP_CREATED).send({
      data: { id: created, name: input.name, status: "active", is_demo: false, role: "owner" },
    });
  });
}
