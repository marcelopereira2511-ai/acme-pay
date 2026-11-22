# 0011. A refund is its own record, and the payment stays paid

- Status: accepted
- Date: 2026-11-16

## Context

Refunds arrive in phase 3. A payment can be refunded in part, more than once, and a refund has a life of its own at the provider: it can be pending for days and it can fail. Two things in the phase 2 schema stood in the way. The payment state machine has no way out of `paid`, on purpose. And the ledger allowed one transaction per payment and kind, which would have refused the second partial refund.

## Decision

**A `refunds` table.** A refund has its own id, amount, status (`created`, `pending`, `succeeded`, `failed`) and provider id. The payment it belongs to stays `paid`; how much went back is the sum of its succeeded refunds, reported as `refunded_minor`.

**The cap is enforced by the database.** A trigger locks the payment row and refuses a refund when the refunds of that payment which have not failed, plus the new one, exceed the payment's amount. The lock makes two simultaneous requests take turns, so both cannot fit into the same remainder. A refund counts against the cap from the moment it is written, before the provider is asked: the amount is reserved, and released only if the refund fails.

**The ledger learns one more kind.** A succeeded refund is a `payment_refunded` transaction that undoes part of the capture: debit `merchant_balance`, credit `provider_receivable`. The uniqueness rule became "one capture per payment" and "one transaction per refund". As with captures ([ADR 0008](0008-ledger-and-state-machine-in-the-database.md)), both directions are checked at commit: a refund cannot be `succeeded` without its ledger transaction, and that transaction must be for a succeeded refund, of the same payment, for exactly its amount.

**Creating one is idempotent, in two transactions around the provider call**, like creating a payment ([ADR 0007](0007-idempotent-payment-creation.md)), with a simpler key: the client's `Idempotency-Key` is a unique column of the refund, and the refund's own id is the key sent to the provider.

**Three writers, one function.** The API, the inbox and reconciliation all apply a provider status through the same function, which only moves a refund forward and books the ledger in the same transaction. Whichever arrives first wins; the others find nothing left to do.

**Who.** Owners and admins, with a second factor verified in the last few minutes. Every request leaves an audit record.

## Alternative rejected

A `refunded` status on the payment, with a `refunded_minor` column. It is the smaller change and reads well for a full refund. It cannot say "40 refunded, 60 pending, and one attempt that failed", and it would have reopened the rule that `paid` is final, which the ledger checks rely on.

## Consequences

Partial and repeated refunds work without touching the payment state machine.

"Is this payment refunded?" is now a sum, not a column. The API computes it; the warehouse (phase 7) will too.

Not handled: Stripe can, rarely, fail a refund after reporting it succeeded. Here `succeeded` is final, so that case would need a manual correcting transaction. It is recorded as a known limit, not a feature.

While the provider is unreachable a refund stays `created` and keeps its amount reserved. The same key retries it for two minutes; after five, reconciliation looks for it at the provider by the id that was sent along and either adopts it or closes it as failed. Reconciliation never sends a refund again, so it cannot refund twice.
