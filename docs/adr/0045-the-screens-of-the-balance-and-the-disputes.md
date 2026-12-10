# 0045. The screens of the balance, the payouts and the disputes

- Status: accepted and built (`/balance`, `/disputes`)
- Date: 2026-12-10

## Context

The API of ADR 0044 reads the balance from the ledger, makes simulated payouts and lists the provider's disputes. The dashboard showed none of it: a merchant could not see what it was owed, could not pay out, and could not tell that a customer's bank had taken a payment back. The screens decide nothing that the API does not, and have to be careful about two things: money that is sent must be sent once, and a role must not be offered a screen the API would refuse it.

## Decision

**Two pages, in the navigation by role.** `/balance` (owners, admins and analysts; the button to pay out only for owners and admins) and `/disputes` (those and support). A role the API refuses gets a not-found page, as for the review queue, and the page asks the API for nothing. The navigation is the API's roles restated in `lib/balance-rules.ts`; the API and the database decide again.

- **The balance** is five figures read from `GET /v1/balance`: what is available and where it came from (captured, refunded, taken by disputes, paid out). Nothing is added or subtracted in the browser or on the server of the dashboard. A balance below zero (a refund or a dispute after a payout, ADR 0044) is said in words and not by colour alone, with what follows from it: payouts are refused.
- **A payout is a dialog**, built as the dialogs for a refund and a new payment are, because it has the same problem: money that is sent must be sent once. The page gives the form an `Idempotency-Key` made on the server; the server action says after every failure what the form must do with it, in the same three words (keep it and stay editable, take a new one, or lock to the identical request because a payout may exist). An unexpected answer, or none, is "may exist": only the identical request may be sent again. A missing or stale second factor is not shown as an error: the person goes to enter a code and comes back to the balance. The merchant comes from the session and the page's own merchant must be the session's (the cookie is shared by every tab); the amount is read in whole minor units, in euros, and never through a float. The API's own messages are never shown: only its status and code are read, and the words are written here.
- **The lists** (payouts and disputes) are the API's pages, newest first, with "Load older" by cursor (a cursor that is not one value is the first page). A dispute shows its payment as a link, its amount, the provider's reason and status in words, and the date by which the merchant must answer. A status or a reason the dashboard does not know is shown as text, never as markup. The page says that answering a dispute is done at the provider.
- **The audit log** knows the new action (`payout.created`, "Payout made"), with the amount in euros.
- **Preview data** covers each state (a won and a waiting dispute, two payouts), and the preview build offers no payout: its answer to a change is "not available in the preview build".

## Alternatives rejected

- **Computing the balance from the lists on the page.** The ledger is the one place that adds money up; a second sum would be a second opinion.
- **A confirmation page for a payout**, instead of a dialog. The step-up already interrupts the flow when it is needed, and the dialog keeps the amount in view; a second page adds a step without adding a check.
- **Answering disputes in the dashboard** (uploading evidence). The provider's dashboard does that, and the system holds no evidence by design: it keeps only what it acts on.

## Consequences

**What the key does not cover.** A retry cannot pay out twice or pay out something else _within the dialog_. Two things lie outside it, as they do for refunds: if the answer to a payout never came, the form is locked to that request, and the person's retry then needs a recent second factor that has lapsed, the API answers with the step-up before it looks at the key, the person goes to the code screen, and the dialog (the key and the lock) is gone; the page they come back to has a new key, and the payouts list, refreshed, shows the earlier payout if it exists. And a person who closes the dialog after an unconfirmed answer gets a new key when they open it again. Neither is closed here: carrying "a payout may exist" through the step-up round trip is the fix, and is not built.

The screens were checked by component and page tests and by the accessibility job (axe, both themes, on both pages), not with a real sign-in and not with a screen reader. The payout dialog was not opened in a real browser against a running API: its answer handling is tested against the server action's contract, and the server action against a stub of the client. Disputes on these screens came from the simulator until 2026-12-10, when two real test-mode disputes were made at Stripe (ADR 0044's addendum); the screens were not looked at with them by Claude.
