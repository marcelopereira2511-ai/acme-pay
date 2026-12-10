# 0037. Creating a payment in the dashboard

- Status: accepted
- Date: 2026-12-09

## Context

Until now a payment could only be created through the API with a token, so the dashboard, the one screen a person actually sees, could not make the thing it lists. The API route (`POST /v1/payments`, ADR 0007) already does everything that matters: it needs the role `payments:write` (owner, admin, developer), takes an `Idempotency-Key`, writes the payment locally in one transaction, calls the provider with no connection held, and records the outcome in a second one. A key that is sent again with the same request gets the same answer; with a different request, a 422.

## Decision

**A "New payment" dialog on the payments page, web only, that asks that route and decides nothing.**

- It is offered only to the roles the API allows (`canCreatePayment`); the API is what refuses everyone else.
- The form has an amount in euros and a description. The currency is not a field: the system takes euros only, and the action sends it, never the form. The merchant comes from the session, and the page's own merchant must be the session's (the cookie is shared by every tab), as for the team and invitations (ADR 0035). The amount is read as whole minor units without floating point (`parseMoneyInput`, as for refunds) and must be at least 0.50, the API's minimum. The description is trimmed, 1 to 255 characters, with no control or format characters. The API did not refuse those (a NUL was a 500 at the database, and a right-to-left override was stored and shown): the same pull request makes it refuse them with a 400, as it does for a merchant's name, and a test reads the API's source so the two cannot drift apart unnoticed.
- **The key.** The page makes an `Idempotency-Key` when it is rendered and the dialog sends it. After a failure the action says what the form must do next, as for a refund (ADR 0015): `edit` (nothing was created: keep the key, change anything), `fresh` (a payment was recorded under the key and is over, such as a provider refusal: take a new key) or `same` (a payment may exist: the fields lock and only the identical request can be sent again, which cannot create it twice). The lock is sticky: an answer that says nothing about the payment that may exist (a limit, a stale page, a form that could not be read) does not unlock it; only a `fresh` does. The fields are also read-only while a request is out. An answer that never came, or a success that is not a payment, is `same`.
- On success the person is taken to the payment, where the checkout link is. The API's words are never shown: the dashboard reads the status and the error code and says its own sentence.
- No second factor is asked. The API does not ask one to create a payment (it moves no money out; the customer pays at the provider's test page), and asking one in the dashboard would be a rule the API does not hold.

## Alternative rejected

Making the key in the browser when the dialog opens. A page that was left open, restored or duplicated would then send a key that another tab already used. Making it on the server when the page renders is the same cost, and a reload gives a new one.

Also rejected: a currency field with one option. It would invite a second option the API refuses, and the rule has one home (the API's `CURRENCIES`, mirrored in `payment-create.ts`).

## Consequences

Pressing Create again cannot create the payment twice. Closing the dialog and starting over can: the page gives a new key when it is rendered again, and an unconfirmed payment may exist in the list behind it, which the message tells the person to look at.

A person can try the whole path (create, pay at the provider's test page, see the webhook book it) from the dashboard, which is what the demonstration needs. The form's limits (euros, 0.50, 255 characters, who may) are copies of the API's, which enforces them again; a drift makes the API refuse what the form sent, and the dialog says so in its own words.

On 2026-12-10 the owner created three payments from this form against Stripe's real sandbox (the local stack with `STRIPE_API_BASE_URL=https://api.stripe.com`) and paid them with test cards; each reached `paid` through Stripe's `checkout.session.completed` webhook (two of the three with the card that is disputed on purpose). A refund from the dashboard was not tried against Stripe's real sandbox.
