# 0009. Stripe Checkout instead of Mollie

- Status: accepted
- Date: 2026-11-16
- Supersedes the provider choice in the engineering plan

## Context

The plan chose Mollie, in test mode, because it is the reference employer for this module. Phase 2 was built against Mollie's published API and a simulator in Mollie's shape.

When it came to getting a test key, Mollie would not issue one: a standard API key belongs to a payment profile, and a profile can only be created after the organisation's business details are filled in. The plan had listed "Mollie gives a test key without business verification" as something to confirm. It does not. The integration could therefore never be run against the real API, and a payments project that has only ever talked to its own simulator proves less than one that has talked to a provider.

## Decision

The provider is Stripe, through Checkout Sessions in `payment` mode. Stripe hosts the payment page, so no card data reaches this system, the same property the plan wanted from Mollie's hosted checkout. A test-mode key is available right after sign-up.

The client is built on Stripe's official SDK, which owns the HTTP details, signing and retries. Everything this system acts on is still validated: the response is parsed against a schema, a session from live mode is refused, and only `sk_test_` or `rk_test_` keys are accepted at startup.

## Alternative rejected

Staying with Mollie and the simulator only. It keeps the Mollie name in the project, but leaves the central integration unverified for good.

Supporting both providers behind the interface was also rejected. It would show the abstraction, at the price of two clients, two simulators and two sets of tests kept in step, in a project whose stated main risk is scope.

Adyen, also Amsterdam-based, asks for a company sign-up for its test account and has the same obstacle.

## What the change cost

The provider sits behind one interface (`PaymentProvider`, two methods). Nothing outside `src/payments/stripe.ts` and the simulator knows which provider is behind it. Idempotency, the ledger, row-level security and the routes did not change in substance.

What did change:

- **Client and simulator.** Rewritten for Stripe's API: form-encoded requests, Checkout Session objects.
- **State machine.** A Checkout Session has no `authorized` or `canceled` state, so both were removed (migration 0003) instead of keeping states that cannot happen. A session's `status` and `payment_status` together map to `open`, `pending`, `paid` or `expired`.
- **Money.** Stripe takes integer minor units, as this system already stores them. The conversion to and from decimal strings that Mollie needed was deleted.
- **Minimum amount.** Stripe's minimum charge in euros is 0.50, now enforced at the API boundary.
- **Idempotency.** Stripe stores the response to a request that started executing, server errors included, and replays it for 24 hours. After a `5xx`, retrying with the same key can never succeed. The key sent to Stripe is therefore the payment id plus an attempt counter that advances only after such a failure. After a timeout, where the outcome is unknown, the key stays the same so that a retry finds the session if it was created.
- **Webhooks, in phase 3.** Stripe signs its webhooks and gives each event an id. That is a natural key for the inbox's unique constraint, which Mollie's unsigned, id-only notifications did not offer.

## Consequences

The design notes in the plan asked for Stripe vocabulary in the mockups (`ch_`, `evt_`, `charge.succeeded`) to be replaced with Mollie's. That instruction is reversed: the provider's ids now are Stripe's.

The project no longer demonstrates Mollie specifically. It demonstrates that the provider could be replaced after the payments core was written, in one step, with the tests for idempotency, the ledger and isolation carrying over unchanged.

Verified against Stripe's published API reference on 2026-11-16 and against the simulator. Not yet verified against Stripe's real API: no key has been added to the environment yet.
