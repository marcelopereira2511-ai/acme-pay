# 0010. Separate database roles for the webhook receiver and the worker

- Status: accepted
- Date: 2026-11-16

## Context

Until phase 3 every database transaction started from a signed-in user, and row-level security scoped it to that user's merchant ([ADR 0005](0005-tenant-isolation-in-postgres.md)). Two services now act with no user at all. The webhook receiver stores a notification before anyone knows which merchant it concerns. The worker finds that merchant, and reconciliation looks for overdue payments across every merchant.

Neither fits a role whose every query is confined to one selected merchant.

## Decision

Two more roles join `acme_app` (the API). The worker connects as `acme_system`. The webhook receiver, which faces the internet, connects as a third, deliberately tiny role, `acme_webhook`, that can only add a notification to the inbox and count a repeat of one. None of the three owns a table or can bypass row-level security, and all of their passwords must differ.

Splitting the receiver out of `acme_system` matters because it is the one component exposed to the public internet. A flaw in it (an RCE, a dependency exploit) is then bounded to writing inbox rows: `acme_webhook` cannot read or move a payment, read a refund, or touch the ledger or the outbox, for any merchant. The worker, which is not reachable from outside, keeps the broader `acme_system` reach that reconciliation needs.

What `acme_webhook` may do: INSERT a notification (its four content columns), UPDATE only `duplicate_count` and `last_received_at` on a repeat, and SELECT only `provider_event_id` and `duplicate_count` to match and count. Nothing else of `webhook_inbox`, and nothing at all of any other table.

What `acme_system` may do:

- **The two queues are its own.** It reads, inserts and updates `webhook_inbox` and `outbox_events` without a merchant selected.
- **It reads payments and refunds across merchants**, to find which merchant a notification belongs to and what is overdue.
- **It writes a merchant's data only inside that merchant.** Updating a payment or a refund, adding a status event or a ledger entry all pass a policy that compares the row's merchant with the one selected for the transaction. With no merchant selected, or the wrong one, the update matches no row.
- **Columns are limited.** On `payments` it may update `status` and `version`; not the amount, the provider's id or the checkout address. Until phase 5 it could not delete anything. Since [ADR 0016](0016-retention-enforced-by-the-database.md) it may delete from four tables (idempotency keys, the inbox, the outbox and the audit log), and only rows older than each table's retention period. It still has no access to memberships, consents or the terms records, and it sees the audit log only as ids and dates.

What `acme_app` gained: the `refunds` table, read access to its own merchant's rows of `webhook_inbox` (every column except `last_error`, which holds raw exception text), and the right to add to `outbox_events` (through the triggers of [ADR 0012](0012-inbox-outbox-and-reconciliation.md)). It cannot read the outbox, and it cannot see or change an inbox row that is not assigned to its merchant.

Because Postgres cannot limit a grant to "only from a trigger", `acme_app`'s outbox INSERT is a plain grant, scoped by policy to its own merchant. A compromised API could thus forge an outbox event about its own merchant (never another's). No consumer trusts the outbox yet; the enqueue triggers move to a dedicated definer role before the first one does (phase 7). This is recorded as a deliberate, bounded gap, not a safe design.

## Alternative rejected

One role, with a transaction-local "system" setting that the policies treat as "any merchant". It needs no second password and no second set of policies. It lost because the setting would be one `set_config` call away for the API as well: any bug or injection in the merchant-facing service could switch isolation off for itself. With two roles the API's connection cannot read another merchant's payment whatever it sets.

A `SECURITY DEFINER` function that resolves a payment id to its merchant was also considered, to avoid cross-merchant read access. It depends on the function's owner being exempt from the forced row-level security, which holds for a superuser on a laptop and is not something to assume of a managed database.

## Consequences

A flaw in the internet-facing receiver cannot read or write a payment, a refund or the ledger directly: `acme_webhook` reaches nothing but the inbox, and only two columns of that for writing. (It can still write the instruction the worker obeys; see the update at the end.)

A flaw in the API cannot be used to read the raw queues. It can act across merchants if it is taken over, because it chooses the merchant its own transactions are confined to; see the update at the end.

A flaw in the worker is still bounded: it can read every merchant's payments and refunds, and it can move a payment or a refund along its states, one merchant per transaction. It cannot change amounts, read who belongs to which merchant, or delete.

Every new table now needs two answers to "who may do what". The integration tests try the forbidden statements as each role.

The cross-merchant read is real and should not be understated: `acme_system` sees payment amounts and descriptions of all merchants. That is the price of reconciliation being one sweep instead of one job per merchant.

**Update, 2026-11-30.** An independent review for the [threat model](../threat-model.md) showed that two sentences above promised more than the roles give.

- **The inbox is an instruction.** The worker applies an event's own snapshot and checks it only against our own row (the id, amount and currency we stored); reconciliation looks only at payments that are `open` or `pending`, so a payment booked as paid is never checked against Stripe again. Whoever holds the webhook secret, or takes the receiver over (which can insert any payload as `acme_webhook`), can therefore book a payment they know the session id of as paid, with its ledger capture. "Cannot move money" is true of the role's direct reach and not of what an inbox row makes the worker do. Recorded as finding F13 of the threat model. Since 2026-12-02 the worker asks the provider before it books a capture or a refund's ledger entries, so a forged row can no longer do that ([ADR 0018](0018-confirm-money-events-with-the-provider.md)); it can still fail or expire a payment that is waiting.
- **A taken-over API is not confined to one merchant.** It chooses the setting its own row-level security reads, so it can name any merchant; it holds `INSERT` on the ledger tables and `UPDATE (status)` on payments and refunds, and the triggers accept anything consistent. The outbox policy that scopes its `INSERT` "to its own merchant" scopes it to whichever merchant it names. The bound is what the triggers check (a balanced, consistent record, no amount changed, nothing deleted), not who the records are about.
