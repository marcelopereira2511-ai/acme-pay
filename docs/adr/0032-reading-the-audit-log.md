# 0032. Reading the audit log

- Status: accepted
- Date: 2026-12-08

## Context

The API has written audit entries since phase 1 (a role changed, a member removed, a refund requested, an account erased) and nothing could read them: the only reader was the person's own export, which is about a person, not a merchant. An audit log nobody can read does not help the owner who has to answer "who did this?": the threat model's W9 (someone denies a change) had a record and no way to look at it.

## Decision

**`GET /v1/audit` lists the selected merchant's entries, newest first, for an owner or an admin.** A new permission, `audit:read`, held by the same two roles as `team:read`. A developer, an analyst and a support member get a 403 (a person with no merchant, or a stranger to the one named, is refused as every other route refuses them). Each entry is `{ id, actor_user_id, action, target, detail, trace_id, occurred_at }`: the id is a string (a bigint), the actor and the target are the pseudonymous ids the log already holds, and nothing is added to what was written. `detail` goes to the client as it was written, so whatever an action puts in it must be fit for every owner and admin to read: roles, amounts and ids today, never a secret or personal data (a comment on the route says so).

**The route filters by merchant itself.** The statement says `WHERE merchant_id = $1` with the merchant of the session, and does not lean on row-level security, because the policies that let a person read their own actions for the export (migration 0006) are about a person: if one of them ever lost its `app_current_merchant_id() IS NULL` guard, the list would show this person's entries of every merchant they belong to. Today no test can show the `WHERE` doing work, because the merchant policy gives the same answer; it is there for the day a policy changes, and the threat model says so.

**Paging and filtering are the payments list's.** Keyset pagination on `(occurred_at, id)`, so entries sharing a moment, or differing by a microsecond, are neither skipped nor repeated (tested with pages of one, two and three over entries that share a moment and entries a microsecond apart, and by taking the id or the microseconds out) and a page does not slow down with depth; the cursor carries a position only. A cursor that is not a position (not JSON, a day that does not exist, year 0000, an id past bigint) is a 400: the review found that a day that does not exist passed the first check, because `Date.parse` rolls "Feb 30" over, and was a 500 at Postgres, here and in the payments list; both lists now share one cursor module that builds the date and reads it back. One filter, `action`, a dotted name of lower-case words (at most 100 characters, so `team.role_changed` and a longer one with digits are both shapes), bound as a parameter; an action nobody wrote is an empty list, not an error; the query is strict, so a `merchant_id` or an actor in it is a 400. The list is read-only: there is no route that changes or deletes an entry (the retention job deletes only past five years, ADR 0016).

**The dashboard shows it at `/audit`, and only to those who may read it.** A table (action in words, who, to whom, what it says, the request id that ties it to the logs, when), an action filter that is a plain GET form (it works with no script and the filter is in the address), and "Load older". The navigation takes the person's role and offers Team and Audit log only to an owner or an admin; the page itself answers "not found" to anyone else. That is a courtesy, not a control: the API refuses the others with a 403 whatever the page does. An entry whose action the page does not know is shown as it was written; a detail that is not a record of values says nothing, and a record of an unknown shape is shown as its plain values (never nested ones), cut at 120 characters, and as text (React escapes it, and a test puts markup in a detail). The preview build shows its samples whatever the filter, as the payments page does.

## Alternative rejected

Exporting the log as a file for the owner to read elsewhere, and leaving the dashboard without a screen. It needs no new route and no screen, but it asks the person to download a file to answer a question about their own merchant, and a file cannot be filtered by action or paged. The CSV export planned for payments, the ledger and reconciliation (B5) is a separate piece of work and does not replace this.

## Consequences

The audit log is readable by the people who run the merchant and by nobody else; a role change or a removal is now something an owner can see after the fact, with the request id to find it in the logs. What the log does not say is still not said: the dashboard shows ids, not names (no names are stored), so naming "who" means asking the person. The log holds only the four actions the API writes today; every new action that changes money, identity or roles must write one, and the page will show it by its written name until it is given a label.

A list of a merchant with a very long history reads by the index on `(merchant_id, occurred_at)`; no measurement was taken, and the list shares the general per-user budget of 120 a minute.
