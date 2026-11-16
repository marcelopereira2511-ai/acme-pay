# 0008. The ledger and the payment state machine are enforced by the database

- Status: accepted
- Date: 2026-11-16

## Context

Two rules must hold whatever the application code does, today or after any future change: a payment only moves along allowed status changes, and the ledger always balances. Rules that live only in application code hold until the first code path that forgets them.

## Decision

**State machine.** The allowed status changes are rows in `payment_status_transitions`. A trigger on `payments` refuses any update whose change is not in that table and any update that does not increase `version` by exactly one. The application keeps a copy of the table to decide whether a status reported by the provider is a step forward; an integration test fails if the copy and the table differ.

**Concurrency.** Updates carry the version they read (`WHERE version = $n`). Of two updates racing on one payment, one matches no row, re-reads and finds nothing left to do.

**Ledger.** Double entry, insert-only. A paid payment debits `provider_receivable` (the provider owes us) and credits `merchant_balance` (we owe the merchant), with one transaction id shared by both entries. Two deferred constraint triggers check at commit that every ledger transaction has entries and that its debits equal its credits. A unique constraint allows one capture per payment. The application role has no `UPDATE` or `DELETE` on any ledger table; a correction is a new transaction.

**Both directions.** A payment cannot be committed as `paid` without a capture in the ledger, and a capture cannot be committed unless its payment is `paid` and its debits equal the payment's amount. The provider's payment id cannot change once set.

**Money.** Amounts are integers in minor units everywhere. The decimal strings the provider uses are produced and parsed with integer arithmetic.

**Atomicity.** The status change, its history row and the ledger posting are one database transaction. There is never a paid payment without its ledger entries.

## Alternative rejected

Checking transitions and balance in the application only. It is easier to read and to change, but the guarantee is then as strong as the least careful caller, and a `CHECK` constraint cannot express "the entries of this transaction sum to zero" because it sees one row at a time.

## Consequences

Direct SQL as the application role cannot reopen a paid payment, change an amount, or commit entries that do not balance; the integration tests try each.

Adding a status or a ledger account type needs a migration, which is the intended friction.

The balance check runs under row-level security as the application role. If it ran without a merchant scope it would see no entries and report zero debits; the check treats zero debits as a failure, so that case fails closed.

Only one kind of ledger transaction exists so far. Fees, refunds and payouts arrive in later phases, and the accounts for them with them.
