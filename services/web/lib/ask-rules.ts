import { hasControlCharacter } from "./control-characters";

/** The longest question the API takes. */
export const MAX_QUESTION_LENGTH = 500;

const QUESTION_RULE =
  "Write a question of 1 to 500 characters, on one line, with no hidden characters.";

/** What is wrong with a question, in words, or nothing if it can be sent to the API. */
export function questionProblem(text: string): string | undefined {
  const question = text.trim();
  const fine =
    question.length >= 1 &&
    Array.from(question).length <= MAX_QUESTION_LENGTH &&
    !hasControlCharacter(question);
  return fine ? undefined : QUESTION_RULE;
}

const HTTP_BAD_REQUEST = 400;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_UNPROCESSABLE = 422;
const HTTP_BAD_GATEWAY = 502;
const HTTP_SERVICE_UNAVAILABLE = 503;

/**
 * What a refused or failed question means for the person, in words written here. Only the status and
 * the error's code are read: the API's own message is never shown.
 */
export function askMessage(status: number, code: string): string {
  if (status === HTTP_TOO_MANY_REQUESTS && code === "ai_daily_limit") {
    return "You have used all of today's questions, or your team has. The count starts again at midnight UTC. Nothing was asked.";
  }
  if (status === HTTP_SERVICE_UNAVAILABLE && code === "ai_budget_unavailable") {
    return "Questions are paused for a moment: the daily counter cannot be reached. Nothing was asked. Try again in a minute.";
  }
  if (status === HTTP_SERVICE_UNAVAILABLE) {
    return "The assistant is not available in this environment (no model is set up). Nothing was asked.";
  }
  if (status === HTTP_BAD_GATEWAY) {
    return "The assistant failed to answer. Nothing was changed. Try again, or word the question differently.";
  }
  if (status === HTTP_TOO_MANY_REQUESTS && code === "question_in_progress") {
    return "Your last question is still being answered. Wait for it, then ask again.";
  }
  if (status === HTTP_TOO_MANY_REQUESTS) {
    return "Too many questions. Wait a minute and try again.";
  }
  if (status === HTTP_UNPROCESSABLE && code === "query_not_allowed") {
    return "The assistant wrote a query that is not allowed to run, so nothing was run. Word the question differently.";
  }
  if (status === HTTP_UNPROCESSABLE && code === "query_too_slow") {
    return "The query took too long and was stopped. Ask for something narrower.";
  }
  if (status === HTTP_UNPROCESSABLE) {
    return "The assistant's query could not run. Word the question differently.";
  }
  if (status === HTTP_BAD_REQUEST) {
    return QUESTION_RULE;
  }
  if (code === "network") {
    return "No answer came in time. The assistant may still be working on it: wait half a minute before you ask again.";
  }
  if (code === "preview_unavailable") {
    return "This is not available in the preview build.";
  }
  return "The question could not be answered. Try again.";
}

const MAX_CELL_LENGTH = 200;

/**
 * A cell of a report as text. The value is whatever JSON the database gave: a string, a number, a
 * boolean, nothing, or something nested. It is shown as text and cut short, never as markup.
 */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) {
    return "—";
  }
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  return text.length > MAX_CELL_LENGTH ? `${text.slice(0, MAX_CELL_LENGTH)}…` : text;
}
