import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HttpError } from "../../shared/errors.ts";
import { hasControlCharacter } from "../../shared/text.ts";
import { parseInput } from "../../shared/validation.ts";
import { assertTermsAccepted, withUserContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";

const HTTP_CREATED = 201;
const HTTP_CONFLICT = 409;
const MAX_NAME_LENGTH = 200;

// The function's own code for "this person belongs to a merchant already" (migration 0012).
const ALREADY_A_MEMBER = "AM409";

// Strict: the owner, the status and whether it is a demo are never the caller's to say.
const createSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(MAX_NAME_LENGTH)
    .refine((name) => !hasControlCharacter(name), "a control character"),
});

function isAlreadyAMember(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === ALREADY_A_MEMBER
  );
}

/**
 * Routes about merchants as a whole, which need a person and no merchant yet. Making one is
 * the database function `create_first_merchant` (migration 0012), the only way the API's role
 * can add a merchant: it decides who the owner is from the request's own person, never from
 * the body, and refuses a person who already belongs to one.
 */
export function registerMerchantCreationRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.post("/merchants", async (request, reply) => {
    const input = parseInput(createSchema, request.body);
    const id = await withUserContext(deps.pool, request, async ({ client, identity, traceId }) => {
      await assertTermsAccepted(client, identity.userId);
      try {
        const result = await client.query<{ id: string }>(
          "SELECT create_first_merchant($1, $2) AS id",
          [input.name, traceId],
        );
        const [row] = result.rows;
        if (row === undefined) {
          throw new Error("create_first_merchant returned no row");
        }
        return row.id;
      } catch (error) {
        if (isAlreadyAMember(error)) {
          throw new HttpError(
            HTTP_CONFLICT,
            "already_a_member",
            "This account already belongs to a merchant",
          );
        }
        throw error;
      }
    });
    return reply.code(HTTP_CREATED).send({
      data: { id, name: input.name, status: "active", is_demo: false, role: "owner" },
    });
  });
}
