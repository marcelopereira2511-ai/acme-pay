# 0012. Inbox, outbox and reconciliation

- Status: accepted; the rule that the worker never calls the provider for an event is superseded for events that move money by [0018](0018-confirm-money-events-with-the-provider.md)
- Date: 2026-11-16

## Context

A payment provider reports what happened through notifications that it may send more than once, late, out of order, or not at all. Until phase 3 the only way a payment changed was someone asking the provider (the refresh route). That cannot scale to every payment, and it cannot see one thing at all: a payment that settles later and then fails looks, to anyone asking, exactly like one still waiting.

In the other direction, later phases need to hear what happened here (the warehouse, the agents) without a status change and its announcement ever disagreeing.

## Decision

**Inbox: store first, act later.** The webhook receiver checks the provider's signature over the exact bytes received, refuses anything older than five minutes, writes one row and answers. The provider's event id is unique in the table, so a repeated delivery lands on the row it already has, is counted there, and is never queued twice. The worker handles each event in one transaction: the event's row is locked, the payment changes, and both commit together. An event is never marked done without its effect, nor applied without being marked done.

**The event's own snapshot is trusted, the order is not.** After the signature check the session inside the event is authentic, so the worker applies it without calling the provider again. Out-of-order delivery is safe because a payment only moves forward: a snapshot older than what is already known is not a step forward and changes nothing. The one notification that carries news no snapshot can (`async_payment_failed`) first applies `pending` from its own snapshot, then `failed`, so it is correct even when it overtakes the event that said `pending`.

**Only what is acted on is kept.** A Checkout Session as Stripe sends it holds the customer's name, email and address. The inbox stores the id, the two status fields, the amount and currency, and our own ids. Nothing personal.

**Failures retry with backoff and then stop.** An event that cannot be handled is retried, less and less often, and set aside as `failed` after a fixed number of attempts. It never blocks the events behind it. The ledger and state-machine checks are deferred to commit by default; the worker forces them immediate inside its per-event savepoint, so even a commit-time violation becomes one counted attempt on that event rather than an error that rolls the whole run back and leaves the event first in line forever.

**Outbox: written by triggers.** A trigger on the status history and one on refunds insert the outgoing event in the same transaction as the change. No code path can change a status and forget the event, and a rolled-back change leaves no event. The worker publishes the queue to Pub/Sub and marks each event published. Within one aggregate the order holds even across failures: a row is skipped while an earlier unpublished one for the same payment or refund exists, so a failed publish that pushes an early event's next attempt out holds back the ones behind it rather than letting them overtake. Across different aggregates the order is not kept. Delivery is at least once: every message carries the outbox id, and a consumer must drop one it has already seen.

Because the triggers run as the caller, the API role holds a plain INSERT on the outbox, scoped by policy to its own merchant; a compromised API could forge an event about its own merchant. No consumer trusts the outbox yet, so before the first one does (phase 7) the triggers move to a dedicated definer role and that grant is dropped ([ADR 0010](0010-a-second-database-role-for-webhooks-and-worker.md)).

**Reconciliation is what makes it correct.** Notifications are the fast path. On a timer the worker asks the provider about every payment and refund that has no final answer, and applies what it hears through the same functions the API and the inbox use. A lost notification costs a delay, not a wrong balance. It also closes two gaps left open before: a payment still `created` forty minutes after it was written (longer than the provider keeps a checkout page open) is marked failed, and an unfinished refund is looked up at the provider and adopted or closed.

**The worker is called, it does not loop.** Its three tasks are HTTP routes that each do one bounded batch ([ADR 0002](0002-one-backend-image-three-entrypoints.md)), guarded by a shared token. Locally a small scheduler service calls them every two seconds, standing in for Cloud Scheduler.

## Alternative rejected

Treating a notification as a hint and fetching the object from the provider every time. It never trusts a payload and is the more common advice. It lost for three reasons: the signature already makes the payload authentic; a fetch cannot report the asynchronous failure, so the payload would be needed for that case anyway; and it makes handling every event depend on the provider being reachable. Reconciliation does fetch, which gives the same safety net without putting a network call in the hot path.

Writing outbox rows from application code next to each status change was rejected for the same reason as in [ADR 0008](0008-ledger-and-state-machine-in-the-database.md): the guarantee would be as strong as the least careful caller.

## Consequences

The same notification delivered five times, or two notifications delivered backwards, produce one status history and one ledger transaction. The integration tests do both.

Events for one payment are published in order, even across workers and failed publishes, because an event waits while an earlier unpublished one for the same payment exists. Events of different payments can still interleave in any order, so a consumer must use the status in the event, not the order of arrival.

Publishing reaches the Pub/Sub emulator only. Publishing to Google Cloud needs credentials and is written with the cloud deployment (phase 6); until then the worker refuses to start without the emulator's address.

The worker's token is a shared secret. On Cloud Run it is replaced by the identity token the scheduler signs (phase 6).

Latency: a notification is acted on at the next scheduler call. Two seconds locally; on Cloud Scheduler the minimum is one minute, so the cloud deployment will need a nudge from the receiver to the worker. Not built yet, and no latency has been measured.

Reconciliation looks at a bounded batch per run, oldest first. With more unfinished payments than one batch holds, the newest wait for a later run.
