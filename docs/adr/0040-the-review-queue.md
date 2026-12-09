# 0040. The review queue for payments that failed here and were paid at the provider

- Status: accepted
- Date: 2026-12-09

## Context

A payment that fails here is final: the state machine has no step out of `failed` ([ADR 0008](0008-ledger-and-state-machine-in-the-database.md), [ADR 0018](0018-confirm-money-events-with-the-provider.md)). A settle-later payment can still be reported failed by a notification that is wrong (a forged event, or a mistaken one), and the provider's session never says "failed", so the worker cannot confirm it. ADR 0018's addendum added a check: for a week after a payment fails, reconciliation compares it with the provider, and one the provider says was paid is logged with a fixed message that a log alert matches. It said what that left undone: "Nothing records that a person has seen one; a `rechecked_at` mark would, and is not built." So the same payment was reported every run for a week, nothing in the dashboard showed it, and the only way to say "I have dealt with this" was to wait.

## Decision

**The finding is kept as a row beside the payment; a person who owns or administers the merchant reads it in the dashboard and acknowledges it with a note; reconciliation stops looking at an acknowledged one. Nothing changes the payment.**

- **The table** (migration 0017). `payment_reviews`, one row a payment, with the reason (`failed_but_paid` is the only one), when it was found, when it was last seen, and, once a person has dealt with it, when and a note of 1 to 500 characters. The two columns of the acknowledgement go together (a table check), and a row points at a payment of its own merchant (a composite foreign key). Nothing deletes a row: it is part of the payment's accounting history and is kept as long as the payment.
- **Who writes what.** Only the worker makes a row: inside the merchant it is working in, for a payment of that merchant that is `failed` at that moment (checked in the policy), and afterwards it can touch one column, `last_seen_at`, and only while the row is open. The API role reads its merchant's rows and can write one column, `note`, only on its merchant's open rows; **the time of the acknowledgement is stamped by a trigger**, so it cannot be chosen (the same lesson as ADR 0039's `next_attempt_at`), and an acknowledged row cannot change again, whoever asks, the table's owner included. The worker reads the marks but not the note.
- **Reconciliation.** When the provider says a failed payment was paid, the worker records or refreshes the finding and logs the same alert as before. The recheck skips payments whose finding is acknowledged: that is the `rechecked_at` mark, as a fact a person set and not a guess. The alert keeps matching what it matched.
- **The routes.** `GET /v1/reviews` (the `reviews:read` permission: owner, admin, analyst, because the people who keep the books should see a question about money) lists up to 100, open ones first, with only the payment's id, amount and currency: no description and no customer detail. `POST /v1/reviews/:paymentId/acknowledge` (`reviews:acknowledge`: owner and admin) takes a note, trimmed, 1 to 500 printable characters on one line, and nothing else. One statement matches only an open finding of the caller's merchant (another merchant's or a missing one is a 404, an acknowledged one a 409 `already_acknowledged`, and two people at once is one success and one 409). Each acknowledgement is audited (`review.acknowledged`, with the **length** of the note, never its text) in the same transaction, and the route is limited to ten a minute per person. The table holds no user id; who acknowledged is in the audit log, which an erasure already handles.
- **The dashboard.** A "Review queue" page, in the navigation for the roles that may read it, with a table of findings (payment link, amount, open or acknowledged, found, last seen) and, for an owner or an admin, a note field and an Acknowledge button on each open one. It says plainly what it is and what to do: a failed payment is not reopened; check the payment at the provider, deal with the money there, then acknowledge with a note; do not put personal details in a note. The button is busy and not off while the request is out; what happened, a success or a refusal, is said in a live region that outlives the row.

## Alternatives rejected

- **Letting `failed` move to `paid` when reconciliation says so.** Already rejected in ADR 0018, and still the reason: it would let a mistaken provider answer, or a bug, undo a final state, and the money would be booked on the strength of a status and not of a person who looked.
- **A `rechecked_at` column on `payments`.** It would put a mutable mark on the table whose rows the state machine and the ledger guard, grant the worker an `UPDATE` there it does not otherwise need for a failed payment, and say nothing about who looked or what they did. A table of findings keeps the payments as they are.
- **Making the note optional.** The point of acknowledging is that somebody says what they checked and did; an empty acknowledgement is a button that makes the alert stop. The note is not verified, and says only what a person chose to write.
- **Storing the user id of whoever acknowledged.** It would add a table to the erasure and the export (ADR 0017) for what the audit log already says.
- **Alerting on the finding in a new channel.** The alert on the log message exists (ADR 0022) and e-mail is a later piece (D2). The queue is where a person goes to look; it does not push.

## Consequences

A finding is a row from the first run that sees it and an open question until a person writes a note. The worker still calls the provider once per failed payment per run for a week, minus the acknowledged ones. A payment that the provider says was paid more than a week after it failed is not found at all (the lookback is unchanged).

A note is free text a person typed and is kept ten years with the payment; the page asks for no personal details and the table cannot enforce it. Past 100 findings the list shows the open ones first and then stops, with no cursor: a finding is rare, and the limit says where it would need one.

Findings of the code before this change were only in the log and are not in the table: the first reconciliation after the migration creates them again for payments still inside the week.
