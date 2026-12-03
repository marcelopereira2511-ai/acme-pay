import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HttpError } from "../../shared/errors.ts";
import { parseInput } from "../../shared/validation.ts";
import { AgentsFailedError, AgentsUnavailableError } from "../agents-client.ts";
import { withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";

const MAX_QUESTION_CHARS = 500;
const MAX_RUNS_SHOWN = 20;
const HTTP_BAD_GATEWAY = 502;
const HTTP_SERVICE_UNAVAILABLE = 503;
const BEARER_PREFIX = "Bearer ";
const HTTP_TOO_MANY_REQUESTS = 429;

const questionSchema = z.strictObject({
  question: z.string().trim().min(1).max(MAX_QUESTION_CHARS),
});

const categoriesSchema = z
  .array(
    z.object({
      name: z.string().min(1).max(100),
      n: z.number().int().min(0),
      passed: z.number().int().min(0),
    }),
  )
  .min(1);

interface EvalRunRow {
  id: string;
  agent: string;
  model: string;
  prompt_version: string;
  test_set_version: string;
  ran_at: Date;
  categories: unknown;
}

function unavailable(): HttpError {
  return new HttpError(
    HTTP_SERVICE_UNAVAILABLE,
    "support_unavailable",
    "The support assistant is not available",
  );
}

/**
 * The support assistant (phase 8, ADR 0024) and the agents' evaluation runs.
 * A question needs the same right as reading payments, because that is all the
 * assistant can do with it, and it reads as the person asking.
 */
export function registerSupportRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  // People with a question being answered, in this instance. One at a time each: a
  // question can be several model calls, and the per-minute budget alone would let
  // one person keep many running at once.
  const inFlight = new Set<string>();

  app.post("/support/questions", async (request) => {
    const body = parseInput(questionSchema, request.body);
    // A short transaction decides who may ask; the slow call to the model is
    // made after it, so a database connection is not held while a model thinks.
    const merchantId = await withMerchantContext(
      deps.pool,
      request,
      "payments:read",
      async (context) => context.merchantId,
    );
    if (deps.supportAgent === undefined) {
      throw unavailable();
    }
    const asker = request.identity?.userId ?? "";
    if (inFlight.has(asker)) {
      throw new HttpError(
        HTTP_TOO_MANY_REQUESTS,
        "question_in_progress",
        "Wait for the answer to your last question",
      );
    }
    // The person's own token, already verified, so the agent can read as them.
    const userToken = (request.headers.authorization ?? "").slice(BEARER_PREFIX.length);
    inFlight.add(asker);
    try {
      const reply = await deps.supportAgent.ask({ question: body.question, userToken, merchantId });
      return {
        data: {
          answer: reply.answer,
          handed_off: reply.handed_off,
          model: reply.model,
          prompt_version: reply.prompt_version,
        },
      };
    } catch (error) {
      if (error instanceof AgentsUnavailableError) {
        throw unavailable();
      }
      if (error instanceof AgentsFailedError) {
        throw new HttpError(HTTP_BAD_GATEWAY, "support_failed", "The support assistant failed");
      }
      throw error;
    } finally {
      inFlight.delete(asker);
    }
  });

  app.get("/agents/evals", async (request) =>
    withMerchantContext(deps.pool, request, "payments:read", async (context) => {
      const result = await context.client.query<EvalRunRow>(
        `SELECT id, agent, model, prompt_version, test_set_version, ran_at, categories
         FROM agent_eval_runs ORDER BY recorded_at DESC, id LIMIT $1`,
        [MAX_RUNS_SHOWN],
      );
      // A row whose categories do not have the expected shape is left out, not shown wrong.
      const runs = result.rows.flatMap((row) => {
        const categories = categoriesSchema.safeParse(row.categories);
        if (!categories.success || categories.data.some((c) => c.passed > c.n)) {
          return [];
        }
        return [
          {
            id: row.id,
            agent: row.agent,
            model: row.model,
            prompt_version: row.prompt_version,
            test_set_version: row.test_set_version,
            ran_at: row.ran_at.toISOString(),
            categories: categories.data,
          },
        ];
      });
      return { data: runs };
    }),
  );
}
