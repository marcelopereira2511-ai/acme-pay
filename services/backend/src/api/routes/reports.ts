import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { runReportQuery } from "../../reports/run-query.ts";
import { guardSql } from "../../reports/sql-guard.ts";
import { ALERT_MESSAGES } from "../../shared/alert-messages.ts";
import { HttpError } from "../../shared/errors.ts";
import { parseInput } from "../../shared/validation.ts";
import { AgentsFailedError, AgentsUnavailableError } from "../agents-client.ts";
import { budgetRefusal } from "../ai-budget.ts";
import { requireIdentity, withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";

const MAX_QUESTION_CHARS = 500;
const HTTP_UNPROCESSABLE = 422;
const HTTP_BAD_GATEWAY = 502;
const HTTP_SERVICE_UNAVAILABLE = 503;
const QUERY_CANCELED = "57014";

const questionSchema = z.strictObject({
  question: z.string().trim().min(1).max(MAX_QUESTION_CHARS),
});

function unavailable(): HttpError {
  return new HttpError(
    HTTP_SERVICE_UNAVAILABLE,
    "reports_unavailable",
    "The reports assistant is not available",
  );
}

/**
 * Text2SQL (phase 9, ADR 0025): a question in words, answered with rows. The model
 * only proposes a query; this route checks it against the allow-list and runs it
 * itself, read-only, as the reports role, inside the asker's merchant.
 */
export function registerReportRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.post("/reports/questions", async (request) => {
    const body = parseInput(questionSchema, request.body);
    // Who may ask is decided before the model is called.
    const merchantId = await withMerchantContext(
      deps.pool,
      request,
      "payments:read",
      async (context) => context.merchantId,
    );
    if (deps.supportAgent === undefined) {
      throw unavailable();
    }
    // A question costs money (ADR 0046), as on the support route: the day's allowance and the
    // person's lock are taken before the model is called, and a failed call is still counted.
    const reservation = await deps.aiBudget.reserve({
      userId: requireIdentity(request).userId,
      merchantId,
    });
    if (!reservation.ok) {
      throw budgetRefusal(reservation);
    }
    let proposal: Awaited<ReturnType<typeof deps.supportAgent.proposeSql>>;
    try {
      proposal = await deps.supportAgent.proposeSql(body.question);
    } catch (error) {
      if (error instanceof AgentsUnavailableError) {
        throw unavailable();
      }
      if (error instanceof AgentsFailedError) {
        throw new HttpError(HTTP_BAD_GATEWAY, "reports_failed", "The reports assistant failed");
      }
      throw error;
    } finally {
      // The model has answered or failed; running the query below costs the database, not money.
      await reservation.release();
    }
    const about = { model: proposal.model, prompt_version: proposal.prompt_version };
    if (proposal.sql === null) {
      // The model's own words for why, at most 200 characters, shown as text.
      const declined = {
        sql: null,
        declined: true,
        reason: proposal.reason,
        columns: [],
        rows: [],
      };
      return { data: { ...about, ...declined } };
    }
    const guarded = await guardSql(proposal.sql);
    if (!guarded.ok) {
      // Neither the query nor the reason goes to the log: the log holds no question text,
      // and the reason quotes names taken from the model's SQL. The count is what is alerted on.
      request.log.warn(ALERT_MESSAGES.queryRefused);
      throw new HttpError(
        HTTP_UNPROCESSABLE,
        "query_not_allowed",
        "The assistant wrote a query that is not allowed",
      );
    }
    const sql = guarded.sql;
    try {
      const result = await withMerchantContext(deps.pool, request, "payments:read", (context) =>
        runReportQuery(context.client, sql),
      );
      return { data: { ...about, sql, declined: false, ...result } };
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error) {
        if (error.code === QUERY_CANCELED) {
          throw new HttpError(HTTP_UNPROCESSABLE, "query_too_slow", "The query took too long");
        }
        // The guard let it through and the database refused it as not allowed or not
        // there: the two disagree, which is what the alert is for.
        if (error.code === "42501" || error.code === "42P01" || error.code === "42883") {
          request.log.warn({ code: error.code }, ALERT_MESSAGES.queryRefused);
        }
        // A query that parses can still fail (a wrong column, a division by zero).
        if (typeof error.code === "string" && /^(22|42)/.test(error.code)) {
          throw new HttpError(HTTP_UNPROCESSABLE, "query_failed", "The query could not run");
        }
      }
      throw error;
    }
  });
}
