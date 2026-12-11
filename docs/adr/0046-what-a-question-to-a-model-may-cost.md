# 0046. What a question to a model may cost

- Status: accepted and built (R1 of the final audit, `docs/security-audit-2026-12-10.md`)
- Date: 2026-12-10

## Context

The support assistant and the data assistant (ADR 0024, 0025) call a paid model. The audit found that the only thing between a
signed-in person and the Google bill was 10 questions a minute per person (ADR 0014) and a budget alert, which warns and does not stop:
no daily allowance, no limit on how much the model may write (`generationConfig` held only `temperature`, and a model's reasoning is
paid as output), and no guard of one question at a time on the data assistant. The one-at-a-time guard of the support assistant was a
`Set` in the memory of each API instance, so two instances allowed two. The request limit also **fails open** when Redis is down
(ADR 0014: the token check and the database still stand), which for these routes meant no limit at all.

Reaching these routes needs an account with a valid session: there is no open sign-up. But any owner or admin can invite people (20 a
day), and a stolen session (the audit's A1) is the same thing as an account.

## Decision

**A daily allowance, counted in Redis, taken before the model is called.** One question to either assistant counts one against the
person's allowance (100 a UTC day) and one against the merchant's (300 a UTC day), together. The check and the counting are one step
(a Lua script), so many instances asking at once cannot let through more than the allowance; a refusal counts nothing. A question that
**fails** is still counted: the call was paid for, and giving it back would let a failing call be repeated for free.

**One question at a time per person, in Redis too,** for both assistants together, with a lock that expires after 60 seconds if it is
never let go. Letting it go compares the lock's own token, so a question that outlived its lock cannot free the next one's.

**When the counters cannot be reached, no question is asked** (503, `ai_budget_unavailable`). The request limit fails open because what
it guards is slowness; this one guards money. A refusal for the allowance is 429 `ai_daily_limit` with `Retry-After` set to the seconds
until 00:00 UTC.

**A ceiling on what the model may write:** `maxOutputTokens` is 4096 on every call. Google's documentation says the reasoning of the
Gemini 2.5 and 3 models counts against it; **that was not verified for this model**, and the bounds below depend on it (if reasoning were
billed outside the ceiling, they would be false). An answer cut at the ceiling is **refused** (a half-written answer, or a half-written
query, is never used); nothing of it is quoted in the error.

**What each call was charged is written down:** one line per call with the model's own token counts (`usageMetadata`: prompt, output,
reasoning, total), numbers only, never the question or the answer, so the cost is measured and not estimated. The line is set up where
the real model is made, so the service and the evals job both write it. **The billed output is `output_tokens` plus `thought_tokens`**
(the first alone understates it), and `total_tokens` can be more than the sum of the three when the model used tools.

The budget is an interface (`AiBudget`) that `ApiDependencies` requires, with a Redis version for production, an in-memory one for
tests, and one that always refuses. A route cannot forget it, and a test cannot reach the real counters by accident.

## Rejected alternatives

- **Only the per-minute limit (what there was).** 10 a minute is 14,400 questions a day for one account, and it was not counted at all
  while Redis was down.
- **The same rule, failing open like the request limit.** Rejected: an outage of the free Redis would remove the only cap on a paid call.
- **Counting in Postgres.** A table and a write for every question, in a database whose role model was just made stricter, for
  counters that are worthless after a day. Redis is already there for exactly this.
- **Doing it in the agents service.** It does not know the merchant, it has no state shared between instances, and the API is where the
  person is already identified.
- **Giving a failed question back.** Simpler to explain, and it turns a failing model call into free retries.
- **Relying on the budget alert or on a Vertex quota alone.** The alert warns after the money is spent. A quota on the project is a good
  second barrier and is the owner's to set (below), but it is a number for the whole project, not a rule about people.

## Consequences

**What is bounded now.** The output of one call is at most 4096 tokens, so at the price on Google's Vertex AI pricing page, read on
2026-12-10 and not checked against anything else (Gemini 3.5 Flash, a regional endpoint: 9.90 USD per million output tokens) at most
about **0.04 USD** of output per call, if the reasoning counts against the ceiling (above). A support
question is at most 6 calls, so at most about 0.24 USD of output; with the allowance, one person's output is at most about 24 USD a day
and one merchant's about 73 USD a day, **if every question used every step and every token**. These are upper bounds on the output only.
The input of a call (the question is at most 500 characters; the rest is the instructions and what the tools return) has no measured
bound: at an assumed 10,000 tokens a call (1.65 USD per million) it adds at most about 30 USD a day for one merchant. That assumption is
what the usage lines are for.

**One merchant's allowance is shared.** Three accounts of one merchant are enough to use up its 300 questions and block the others in
it for the rest of the UTC day (a person is capped at 100). That is the cost of a cap per merchant; a member who wants to deny the
assistants to their own team can.

**What the lock does and does not cover.** It lasts 60 seconds if it is never let go, and the API stops waiting for the model after 30,
so the lock always outlives the wait. The agents service may still be finishing a call the API gave up on (ADR 0024), so two calls can
briefly overlap; both were counted. If Redis runs the reservation and the reply is lost on the way back, the question is counted and the
lock is held, the person is refused with a 503 and can ask again after at most 60 seconds: it fails closed and costs one question.

**What was read about the ceiling for the whole project (2026-12-11).** There is no Vertex AI quota to lower for this model: the console lists every row as not adjustable and the quota API reports no per-minute request limit and a token limit of -1 for Gemini, which looks like dynamic shared quota (an inference, not confirmed by Google). The ceiling that remains is the free-trial credit of the Google Cloud account (266.21 EUR and 65 days left on that date): a trial account stops at the end of its credit and is billed only after an upgrade, which the owner will not do. That is the documented behaviour of a trial account and was not tested. It does not replace the allowance above, which is the only bound per person and per merchant.

**What is not bounded.** The total across merchants and people: each merchant, and each person an owner invites, has an allowance of
their own. A ceiling for the whole project is a quota on Vertex AI in the Google Cloud console, which only the owner can set. The budget
alert still warns, and still does not stop.

**A refusal is said in words.** The dashboard has a sentence for each of the two new answers; the API's own message is never shown.

**Redis is shared.** The counters use two or three commands a question in the same free-plan Redis as the rate limits and the login: a
few hundred questions a day are nothing against 500,000 commands a month, and the login already refuses when Redis is down.

## Not verified

- **`maxOutputTokens` against the real model.** It is the documented field and the tests prove it is sent and that a cut-off answer is
  refused, with a fake transport. It was **not** run against Vertex AI, so neither is whether the reasoning counts against it. A model that reasons at length on a hard question could reach
  4096 and be refused; the first run of the evals (the owner's, after the deploy) shows it, and the constant is the one thing to change.
- **The token counts.** None have been measured yet; the lines now exist. Read them in Cloud Logging (`jsonPayload` or the text
  `"event": "model_usage"`) after the first real questions, and replace the assumptions above with them.
- **The allowance numbers** (100 and 300) are a judgement about a demo and a small team, not a measured need.
- **Two instances racing on the very first question of a day** are covered by the script's atomicity and tested against one Redis with
  parallel clients, not against two Cloud Run instances.
