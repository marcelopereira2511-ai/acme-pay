# 0018. Confirm the events that move money with the provider

- Status: accepted
- Date: 2026-12-02

## Context

[ADR 0012](0012-inbox-outbox-and-reconciliation.md) decided that the signature makes an event authentic, so the worker applies the session or refund inside it and does not call the provider. It rejected "fetch the object every time".

The threat model (H8, F13) found what that trust costs. The signature is checked by the receiver, but the inbox is written by the receiver's database role, and the worker reads the row, not the request. A leaked webhook secret, or a taken-over receiver (which can insert any payload as `acme_webhook`), lets someone put a row that says a payment was paid or a refund succeeded. The worker believed it and posted the ledger capture, so the ledger said the platform owed a merchant money no customer paid. Reconciliation did not help: it looks only at payments that are `open` or `pending`, so a payment booked as paid was never checked again.

The knowledge needed to forge a row is small: a `cs_test_` id of the target, which a merchant knows for their own payments.

## Decision

**Before the worker books money, it asks the provider.** Two transitions move money, and only they are checked:

- a session event whose snapshot reads as paid, before the capture is posted (`confirmPaid`);
- a refund event whose status is succeeded, before the refund's ledger entries are posted (`confirmRefundSucceeded`).

The worker fetches the object from the provider once and applies what the provider says, not what the row says. The event is ignored, with the outcome `not_confirmed_by_provider`, when the provider says the payment is not paid or the refund has not succeeded, or does not know the id. It is a failure that is retried, like any other, when the provider cannot be reached. It is a `provider_mismatch` failure when the provider's amount or currency differs from the event's.

The fetch comes after the worker has found the payment or refund in our own database, so a forged row naming an id we do not hold costs no provider call, and before any write, so a failure leaves nothing to undo. The check on an async-failure event that does not read as a settle-later payment comes before it, because it needs no network.

Every other event (pending, failed, expired, the open snapshot) still applies its own snapshot as ADR 0012 decided. Only the transitions that move money pay for a network call.

## Alternative rejected

Fetching on every event, which ADR 0012 already rejected, and which is still the wrong cost: it puts the provider in the path of events that move no money, and it cannot report an asynchronous failure.

A narrower alternative was to leave the worker alone and have reconciliation also re-verify recently paid payments. It was rejected as the only control because it detects a forged capture after the ledger has already said the money exists, and the outbox has published the event. It remains a possible second layer.

## Consequences

A forged row can no longer book a capture or a refund. The tests insert one as the receiver's role (`test/integration/forged-events.test.ts`) and check that the payment stays open, the refund stays pending, the ledger is untouched and the inbox row says why. The refund test was mutated (confirmation off) and fails.

The worker now depends on the provider being reachable to book a payment, where before the notification alone was enough. When the provider is down such an event waits and is retried with backoff, and reconciliation covers it too. A legitimate event that arrives before the provider's own read of the object catches up is ignored, and reconciliation books it at its next run, since the payment is still `open` or `pending`. The first is only a delay.

The provider call is made inside the per-event transaction, which holds one pooled connection and the event row's lock for as long as the call takes. Other workers skip a locked row, so nothing waits on it, and the call is bounded by the provider client's timeout.

What this does not close. A forged event can still move a payment from `pending` to `failed` or `open` to `expired` with its own snapshot, which denies a payment without moving money, and reconciliation does not recheck a payment it has marked failed. A forged row naming a real id of a payment we hold causes one provider call, bounded by the batch size of an inbox run; a flood of them is the receiver's rate limit's job. Neither is fixed here. The first is recorded in the threat model against H8.

This supersedes the part of ADR 0012 that says the worker never calls the provider while handling an event, and closes, for the two transitions that move money, the exposure [ADR 0010](0010-a-second-database-role-for-webhooks-and-worker.md) records under "The inbox is an instruction".
