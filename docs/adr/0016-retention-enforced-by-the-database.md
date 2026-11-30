# 0016. Retention periods, enforced by the database

- Status: accepted
- Date: 2026-11-29

## Context

Nothing was ever deleted. No database role had the right to, and ADR 0007 left idempotency keys "indefinitely for now" with a note that a period would come in phase 5. Keeping data longer than it is needed is itself a GDPR matter (storage limitation), and the stored data is not all of one kind:

- **Accounting records**: payments, their events, refunds and the ledger. Kept for the period the accounting rules ask, which in Portugal is ten years (to be confirmed by an accountant or a lawyer; the project's data is synthetic and test-mode, so this is the design for a real deployment).
- **Operational records**: idempotency keys (the stored response holds the payment as created, including its free-text description), the webhook inbox (its payload is already minimised and holds no customer data) and the outbox.
- **The audit log**: a security trail of who changed money and permissions, with a pseudonymous user id (the link to a person lives in Supabase).
- **Terms acceptances and consents**: proof that someone accepted a text. Their erasure belongs to the data-subject rights, which come in the next block.

The owner approved the periods below on 2026-11-29.

## Decision

| Data                                      | Kept for                                         | Deleted by                           |
| ----------------------------------------- | ------------------------------------------------ | ------------------------------------ |
| Payments, payment events, refunds, ledger | 10 years                                         | nothing: no job touches them         |
| Audit log                                 | 5 years                                          | the retention job                    |
| Idempotency keys                          | 30 days                                          | the retention job                    |
| Webhooks processed or ignored             | 90 days, from when they were processed           | the retention job                    |
| Webhooks set aside as failed              | 180 days, from their receipt                     | the retention job                    |
| Outbox events, once published             | 30 days, from when they were published           | the retention job                    |
| Terms acceptances, consents               | while the account exists; then 3 years, unlinked | the data-subject rights (next block) |
| Rate-limit counters                       | 60 seconds                                       | Redis, by expiry                     |

**The periods are written into the database's row-level security, not into configuration.** The worker's role may delete from four tables, and each DELETE policy lets it delete only rows older than the table's period (`migrations/0005_retention.sql`). It has no DELETE on a payment, a refund or the ledger at all. Where a policy has to read the row it also gets a SELECT policy with the same age condition and column-level SELECT, so on `idempotency_keys` and `audit_log` the role cannot even see a row too young to delete, nor read a stored response or an audit entry's content. The job in `src/worker/retention.ts` repeats the periods only to choose which rows to try, and a test compares its numbers with the text of the policies.

**What the database guarantees, and what it does not.** A row is deleted only after its period has passed, counted from an instant the worker cannot move into the past. For `idempotency_keys` and `audit_log` that instant is a column the worker cannot write. For `webhook_inbox` and `outbox_events` the period counts from when the row was processed or published, which the worker does write, and the first build let it move that instant back and then delete: `UPDATE ... SET processed_at = '1970-01-01'` followed by `DELETE` emptied the table, unfinished webhooks and unpublished events included. A trigger on each table now stamps `processed_at` and `published_at` with `now()` the first time they are set, whatever was asked, and refuses any later change. **Not guaranteed:** that an old unfinished webhook or unpublished event is kept for ever. A compromised worker can mark one and then wait out the period; what the database ensures is that it cannot make one look old and delete it at once, and that a row younger than its period is never deleted.

**One bounded run, every hour.** `POST /tasks/retention` (the same token as the other worker tasks) deletes, per table, batches of `RETENTION_BATCH_SIZE` rows (1000 by default), up to ten batches, stopping at the first that is not full; so a backlog is worked off over a few runs. Each batch is its own transaction and takes a per-table advisory lock, so two runs at once do not pick the same rows (the second backs off). A table that fails is reported and the others still run: one that never works, a timeout say, cannot keep the rest from being cleaned. The answer and the log carry counts and the names of failed tables, and a failure is logged with the table and the database's error code, never anything about a row. Locally the scheduler calls it every `RETENTION_INTERVAL_SECONDS` (3600); in the cloud it becomes a Cloud Scheduler job (phase 6).

**Four indexes** serve the age predicates, so a run reads the rows that are due and not the whole table (`created_at` on the keys, `occurred_at` on the audit log, `published_at` on published events, and `received_at` on webhooks that are not `received`, partial). Each costs one index entry per insert, and appends arrive in time order.

## Alternatives rejected

**A broad DELETE grant and the periods in the job's configuration.** The simplest, and the usual way. It makes the worker's compromise a data-loss event: a bug or an attacker with the worker's credentials could delete everything in four tables, and the audit log with it. Putting the periods in the policy costs a migration to change one, which is the right friction for a legal period.

**Counting from a column the worker cannot write** (`received_at`, `created_at`) on the webhooks and the outbox, instead of triggers. Simpler, and it needs no trigger, but it changes what was approved: an event unpublished for twenty days and then published would be deleted ten days later, not thirty. A trigger keeps "from when it was published".

**A CHECK that the processing time is not before the receipt.** Declarative, but it only stops a young row from being aged: an old unfinished row could be backdated to its receipt and deleted at once.

**Partitioning by month and dropping old partitions**, or a database scheduler such as pg_cron. Both delete cheaply and need no job, but they need extensions or an owner role on a managed database, and neither expresses "published more than 30 days ago" or "processed, not failed".

**Deleting the accounting records after ten years in the same job.** Nothing here can be that old, and a delete path on the ledger is the thing the project works to avoid. When it matters, it is a separate, reviewed decision.

## Consequences

**A period is a migration.** Changing one is deliberate; the TypeScript constants and the SQL must agree, and a test fails if they do not. A job period shorter than the policy's would not delete too early (the database refuses) but would stall, picking the same refused rows for ever.

**A webhook delivered again after 90 days would be treated as new.** The provider retries for days, not months, and reconciliation settles state from the provider's own answer, so this is not a real path.

**An idempotency key reused after 30 days makes a second payment.** Clients retry within hours.

**The audit log is no longer insert-only for every role.** It is for the API and the receiver; the worker's role may delete an entry once it is five years old, and no sooner. **Audit entries for a refund expire at five years while the refund itself is kept ten.** That should be confirmed with an accountant, and there is no legal-hold switch: nothing stops the job for a record that is under investigation.

**Not covered here:** the data of an erased account (next block); the platform's logs, which carry no personal data and get a retention period in the cloud (phase 6); and the processors' own retention (Supabase, Stripe).

**Measured, on this laptop:** with 200 000 idempotency keys past their period in the table, the query that picks a batch is an index scan (0.2 ms for 1000 rows), and one run deleted 10 000 keys in about 0.45 s; the whole backlog was gone in twenty runs. That is one table on one machine, not a capacity; a real deployment would size the batch from its own data.

**Verified:** against a real Postgres, that the job deletes exactly what is past its period and nothing at the boundaries (a day either side, including the five years of the audit log), that it never touches a payment, a refund or the ledger, that a run is bounded and finishes on the next, that a table that fails does not stop the others, that two runs at once back off, that the worker's role cannot delete a younger row, an unfinished one, or any financial table, cannot make a row look old and then delete it (both the webhook and the outbox, the case the first build missed), cannot read what it has no need to, and that the API's and the receiver's roles cannot delete at all; fourteen mutations of the migration and the job, each caught; and in the running stack, the counts above. **Not verified:** the periods themselves against the accounting rules, and the scheduler's hourly run (the route was called by hand).
