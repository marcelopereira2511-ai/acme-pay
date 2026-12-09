# 0018. Confirm the events that move money with the provider

- Status: accepted
- Date: 2026-12-02

## Context

[ADR 0012](0012-inbox-outbox-and-reconciliation.md) decided that the signature makes an event authentic, so the worker applies the session or refund inside it and does not call the provider. It rejected "fetch the object every time".

The threat model (H8, F13) found what that trust costs. The signature is checked by the receiver, but the inbox is written by the receiver's database role, and the worker reads the row, not the request. A leaked webhook secret, or a taken-over receiver (which can insert any payload as `acme_webhook`), lets someone put a row that says a payment was paid or a refund succeeded. The worker believed it and posted the ledger capture, so the ledger said the platform owed a merchant money no customer paid. Reconciliation did not help: it looks only at payments that are `open` or `pending`, so a payment booked as paid was never checked again.

The knowledge needed to forge a row is small: a `cs_test_` id of the target, which a merchant knows for their own payments.

## Decision

**Before the worker does something it cannot take back, it asks the provider.** An event's snapshot is confirmed when it would:

- book a capture (a session that reads as paid), or close a payment for good (a session that reads as expired), before the ledger entries or the status change are written (`confirmSession`);
- book a refund's ledger entries (succeeded), or free its amount to be refunded again (failed or canceled), or be the first event to say which provider refund is ours (`confirmRefund`).

The worker fetches the object from the provider once and applies what the provider says, not what the row says. The event is ignored, with the outcome `not_confirmed_by_provider`, when the provider's copy does not carry the same status, or does not know the id. It is a failure that is retried, like any other, when the provider cannot be reached, and a `provider_mismatch` failure when the provider's amount or currency differs from the event's.

**A refund has to be ours.** A refund event is found by the provider's id or by the id of our refund that rode along in its metadata, so a forged row could point at a real refund of someone else's, made in the provider's dashboard for example, with the same amount. The provider's own copy must carry our refund's id (`ourRefundId`, from the metadata we sent when the refund was asked for), or the event is refused. The same check stops a forged `refund.created` from attaching an id we never received to our refund, after which the real id would never match again.

The fetch comes after the worker has found the payment or refund in our own database, so a forged row naming an id we do not hold costs no provider call, and before any write, so a failure leaves nothing to undo. The check on an async-failure event that does not read as a settle-later payment comes before it, because it needs no network.

Events that move nothing that cannot be taken back (a pending refund whose provider id we already hold, a session that reads open or pending) still apply their own snapshot as ADR 0012 decided. Only the others pay for a network call.

## Alternative rejected

Fetching on every event, which ADR 0012 already rejected, and which is still the wrong cost: it puts the provider in the path of events that move nothing, and it cannot report an asynchronous failure.

A narrower alternative was to leave the worker alone and have reconciliation also re-verify recently paid payments. It was rejected as the only control because it detects a forged capture after the ledger has already said the money exists, and the outbox has published the event. It remains a possible second layer.

## Consequences

A forged row can no longer book a capture or a refund, close a payment that is still open, close a refund that is still going through, or attach a stranger's refund to ours. The tests insert rows as the receiver's role (`test/integration/forged-events.test.ts`): each of these leaves the payment or refund as it was, the ledger untouched and the inbox row saying why. Each of those tests failed on the code as it was, and the refund-ownership test fails with the check switched off.

The worker now depends on the provider being reachable for these events, where before the notification alone was enough. When the provider is down such an event waits and is retried with backoff, and a failure counts one of its attempts: a run of several events against a provider that does not answer can last up to the number of events times the provider client's timeout, each attempt used, and an event that runs out of attempts is set aside as `failed`. Reconciliation covers it from there, but only while the payment or refund is still unfinished. A transient refusal that the client reports as a rejection makes a genuine event `ignored` instead, which reconciliation covers on the same condition.

The provider call is made inside the per-event transaction, which holds one pooled connection and the event row's lock for as long as the call takes. Other workers skip a locked row, so nothing waits on it.

What this does not close. A forged `checkout.session.async_payment_failed` can still move a waiting payment from `pending` to `failed` with its own snapshot, because the provider cannot confirm an asynchronous failure: the session stays complete and unpaid ([ADR 0012](0012-inbox-outbox-and-reconciliation.md) says why). That is not only a denial. If the customer's money then arrives, the event that says so finds a payment that is already `failed`, which is final, and the payment is never booked as paid, and reconciliation does not recheck a payment it has marked failed. This is recorded against H8 and is not fixed here; the way to close it is to have reconciliation look again at payments that failed asynchronously. A forged row naming a real id of a payment we hold also causes one provider call, bounded by the size of an inbox run; a flood of them is the receiver's rate limit's job.

This supersedes the part of ADR 0012 that says the worker never calls the provider while handling an event, and closes, for these transitions, the exposure [ADR 0010](0010-a-second-database-role-for-webhooks-and-worker.md) records under "The inbox is an instruction".

## Addendum, 2026-12-03: the asynchronous failure (H8)

The one event this decision left unconfirmed was `checkout.session.async_payment_failed`, because the provider's session never says "failed": after a settle-later payment fails it still reads as complete and unpaid. Two things now cover it. The worker asks the provider before applying the failure too, and ignores it if the provider says the payment is not still waiting, which catches a failure claimed for a payment that has meanwhile been paid. And reconciliation compares every payment that failed in the last week with the provider; one the provider says was paid is logged with a fixed message that an alert matches (ADR 0022). It is not reopened, because a failed payment is final in the database and turning that rule off for one case would weaken it for all; a person decides. The cost: one provider call per failed payment per run for a week, and the same payment is reported every run until a person acts (the alert sends one e-mail and closes itself a day after the condition stops); past `limit` failures in a week, the oldest are no longer looked at. Nothing records that a person has seen one; a `rechecked_at` mark would, and is not built (it is, since [ADR 0040](0040-the-review-queue.md): the finding is kept, a person acknowledges it with a note, and reconciliation stops looking at an acknowledged one). Rejected: letting `failed` move to `paid` when reconciliation says so, which would let a mistaken provider answer, or a bug, undo a final state.
