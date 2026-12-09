# 0039. Sending a failed webhook back to the worker

- Status: accepted
- Date: 2026-12-09

## Context

The worker handles an inbox event up to `INBOX_MAX_ATTEMPTS` times, each later by a doubling delay, and then sets it aside as `failed` ([ADR 0012](0012-inbox-outbox-and-reconciliation.md); "failed: gave up after the last attempt; needs a person"). Until now nothing gave that person a way to act: the dashboard's inbox page is read-only, and the API's database role cannot write the inbox at all (ADR 0010). A merchant whose provider was down for an hour, or whose payment was not yet linked to its session when the event came, could only wait for someone with database access.

Two facts about the code decided the shape of this:

- **A failed row had no merchant.** The worker wrote `merchant_id` only when an event was handled; the update for a failure left it empty. Row-level security shows a merchant only its own rows, so a failed event was invisible to the very person who could fix its cause.
- **`processed_at` cannot change once set** (migration 0005, so that nobody can backdate a row and delete it). A failed row has it set, so a row sent back to the queue could never be marked processed again: the worker's update would be refused.

## Decision

**An owner or an admin sends one failed event back to the worker; the worker handles it once, as it handles any event.**

- **The route.** `POST /v1/webhooks/inbox/:id/retry`, behind a new permission `webhooks:retry` (owner and admin; reading the inbox stays open to every role). It needs no second factor and no Idempotency-Key: what it changes is a row's status and the time the worker may take it, and asking twice is the same as asking once (the second answer is a 409 `not_failed`). Each send-back writes an audit entry (`webhook.retried`, with the provider's event id and the attempts so far) in the same transaction. It is limited to ten a minute per person.
- **What it does to the row.** `status` goes from `failed` to `received`, in one statement that matches only a failed row of the caller's merchant. The attempts are **not** reset. The worker therefore takes the event on its next run, tries it once, and, if it fails again, sets it aside again with the count one higher. A person who fixed the cause gets the event handled; a person who did not gets one more try and an honest count, and cannot make the provider be asked five more times by a click.
- **What the database allows** (migration 0016), as narrowly as it can say it. A policy `FOR UPDATE TO acme_app` whose `USING` is "this merchant's row, and `failed`" and whose `WITH CHECK` is "this merchant's row, and `received`", and a grant of `UPDATE (status)` only. The API role cannot mark an event processed or ignored, cannot touch one that is not failed, cannot change the attempts, the payload, the error or the merchant, and still cannot delete or insert.
- **The set-aside time and the time the worker takes the event are set by the trigger, not by the caller.** `webhook_inbox_stamp_processed` now also does one thing: when a row goes from `failed` to `received` it sets `processed_at` to null and `next_attempt_at` to now, whatever the statement said (a first version put `next_attempt_at` in the API role's grant, and a database review showed a caller could then write `-infinity`, jump the queue, or `infinity`, and park the row for ever, where it could neither be retried nor purged). Every other change of a time that is already set is refused as before, and when the worker finishes it stamps the time again from the database's clock. Nobody can write the value, so the anti-backdating rule holds; the age used to delete a failed row is the time it was received, which no application role can write (0005).
- **The worker records the merchant of a failure.** When handling fails after the payment (or the refund) was found, the failure is thrown with the merchant and the payment, and the update that sets the row aside writes them (`coalesce`, so a failure that does not know them leaves what is there). A failure before the event could be tied to anything (a payment not yet linked to its session) stays unattributed, and so invisible to merchants: that is the platform operator's to see.
- **Still true:** a retry never reopens a failed payment. The worker's confirmation with the provider (ADR 0018) and the payment state machine decide what the event can change; `failed` is terminal, so an event about a payment that failed here does nothing to it. That case is the review queue of B3.
- **The dashboard** shows a Retry button on a failed event, to the roles that may (an extra column that other roles do not see). There is no confirmation dialog: the action is bounded as above, audited, and what it does is shown at once in the row. The button is off while the request is out, a stale page (the event was already sent back, or deleted) is refreshed and told so, the page's merchant must be the session's, and when the row's button goes the focus moves to the table and a live region says it was done.

## Alternatives rejected

- **Resetting the attempts to zero.** A fresh set of five tries per click: five calls to the provider and a history that no longer says how often the event failed. A person asking again is the honest way to get another try.
- **Making the dashboard route do it as the worker's role.** It would give the internet-facing API the worker's reach over every merchant's payments for the sake of one status. The narrow policy gives the API exactly the status change and nothing else.
- **Letting a developer do it.** A retry can make the worker book a payment (as far as the provider confirms it), which is as consequential as a refund's inverse. Refunds are for owners and admins; this follows them. Reading stays open to every role.
- **Asking a second factor.** It would protect an action whose worst result is the worker doing what it does by itself every few minutes, after asking the provider. The audit entry shows who asked.
- **Re-inserting the event as a new row.** The provider's event id is unique so that a replay cannot be processed twice (H2); a second row would defeat that for the one case where a person asks for it, and would lose the history.

## Consequences

Failed events that the worker could attribute now appear in the merchant's inbox with the status `failed` and have a button. Failed events it could not attribute do not, and nothing in the dashboard says that some exist.

A compromised API role can now requeue any failed inbox row of a merchant it names (threat model D5): the worker asks the provider again before it books anything, so the effect is bounded by what the provider says, but it is a write the role did not have.

What the retry ends in depends on why it failed. If handling throws (the provider unreachable, an amount that does not match) the event is set aside again with the count one higher. If the provider simply disagrees with the event about the status, the worker closes it as `ignored` (`not_confirmed_by_provider`), and it cannot be sent back again.

Failed rows from before this change carry no merchant (the worker never wrote it) and there is no backfill: no merchant sees them, and the platform operator can still send one back by hand. A retry does not move `received_at`, and a failed row is deleted 180 days after it (ADR 0016), so an event retried late and failing again can be deleted soon after; one that ends `ignored` gets 90 days from then. The worker writes the merchant and payment from the first failed attempt, so an event is attributed while it is still `received`, not only once it is set aside. The demo merchant is not read-only for this action (it is for the team and for invitations): a retry is idempotent and the worker confirms with the provider.

The retry's 409 and 404 are decided by the same statement as the write, so two people asking at once queue it once; the loser is told the event is no longer failed. The `merchant_id` condition in the policy's `USING` is a second barrier behind the select policy (an update can only match rows the role can see), and no test can show it working.
