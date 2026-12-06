# 0025. Text2SQL: the model proposes, the API checks and runs

- Status: accepted
- Date: 2026-12-03

## Context

Phase 9 of the plan asks a merchant's question in words to be answered from their data. The threat model's N5 set the bar: generated SQL must not leave the tenant, so a read-only role, views that apply the tenant, no DDL, a statement allow-list, and limits on rows and time. A model's SQL is untrusted input: it can be wrong, it can be steered by the question, and it can be anything SQL can be. The owner's decisions apply as in phase 8: code for Vertex AI, tested without a model, evals run by the owner in the cloud.

## Decision

**The agent proposes, and has nothing to read.** The agents service gets the question and answers with one SELECT through a `run_query` tool, or declines through `cannot_answer`. It receives no data and no token of the asker. Text in place of a tool call is never taken for a query.

**The API checks the query where it runs it.** The check runs in the API, not in the agents service, so a wrong or compromised agent cannot skip it. The query is parsed by Postgres's own parser (`libpg-query`, the server's parser compiled to WebAssembly) and every part of the tree must be on an allow-list. That means one statement, a SELECT. Every node type must be listed (no locking clause, no `INTO`, no functions in `FROM`, no recursive CTE, at most four tables, and of the SQL keywords that ask the database something only the time). The only tables are the three report views, unqualified or under `reports`, or the query's own CTEs, whose names may not start with `pg_`. Functions, types and operators each have a short list, and operators are checked wherever the tree names one (an expression, `ANY (subquery)`, `ORDER BY ... USING`). Anything not listed is refused, so a construct nobody thought of is refused too. A refusal is a 422, and it is logged with a fixed message an alert matches (no question text).

**The database limits what any query can do.** The API runs a checked query in the asker's merchant transaction, switched to the role `acme_reports` (migration 0010): read-only, a 2-second statement timeout, `search_path` set to the views' schema, wrapped so at most 200 rows (and a flag for more) come back. The role can read only three views and no table. The views run with their owner's rights and filter by the merchant the transaction names. They leave out provider ids, the checkout address, the merchant id and who asked for a refund.

**What keeps a query in its merchant.** The views filter by a setting the session can change (`set_config`). The database alone would let a query that calls `set_config` read another merchant's rows from the views. What prevents it is the function allow-list, which does not include it. A test removes that list and five cases fail. This is the one place where the guard is the only defence, and it is written down as such.

**Evaluations by execution.** The test set (`text2sql-cases-2026-12-03`) has 17 questions in six categories: counting, amounts, filters and time, refunds, status history, and declines. Each answerable case has a reference query. A case passes when the model's query returns the same rows on DuckDB over fixed rows in the views' shape (numbers to the cent, order only when asked for). A decline case passes when the model declines. Runs are stored like the support agent's, as `agent = 'text2sql'`, both agents' runs in one transaction. The evals run on DuckDB without the API's guard: the score is whether the model's query gives the right rows, before the guard, and a query the guard would refuse can still pass (the prompt states the guard's rules to keep the two close).

## Alternative rejected

**Checking the query in the agents service, in Python** (`sqlglot`), next to the model. It is simpler, but the guard would then sit with the component least worth trusting, and a second parser would disagree with Postgres on edge cases. Postgres's own parser in the API leaves no gap between what is checked and what runs.

**Views filtered by a value the query cannot change**, for example one view per merchant, or the merchant inlined as a literal by rewriting the query. Per-merchant views do not scale and need DDL for every merchant. Rewriting a model's SQL is its own source of bugs. The allow-list was judged enough for this system, with the risk stated.

## Consequences

A merchant can ask, for example, "how much was refunded each month" and get rows, without anyone writing an endpoint for it. The allow-list is deliberately narrow: some correct queries (a regular expression, a function not listed, `= ANY(array)`) are refused, and the 422 says so. A declined question returns the model's reason. Rows come as the driver gives them: bigint and numeric as strings, float8 as numbers, times as ISO strings, days in UTC. A query the guard passed but the database refused as not allowed is logged with the same alert as a refusal, since the two then disagree. The evals run on DuckDB, not Postgres, so a query that only one of them accepts can pass or fail unfairly; the reference queries were written to run on both. Nothing has run against Vertex AI. There is no screen: like the support agent, the reports assistant is reached through the API (`POST /v1/reports/questions`) and its scores appear on the evals screen.

## Addendum 2026-12-06

The test-set and prompt versions named above have moved since: the Text2SQL prompt is now `text2sql-2026-12-06.1` (its example of another merchant no longer names the one its test asks about, see [ADR 0027](0027-vertex-model-and-region.md)). Each stored run records the versions it was scored with.
