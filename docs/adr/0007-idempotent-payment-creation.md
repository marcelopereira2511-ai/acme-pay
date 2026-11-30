# 0007. Payment creation is idempotent and never holds a transaction across the provider call

- Status: accepted
- Date: 2026-11-16

## Context

Creating a payment touches two systems: our database and the payment provider. A client that gets a timeout cannot know whether the payment was created, so it retries. Without protection the retry creates a second payment. The provider call can also take seconds or fail, and a database transaction held open while waiting for another company's server ties up a connection from a small pool.

## Decision

`POST /v1/payments` requires an `Idempotency-Key` header and works in three steps.

1. One transaction claims the key (unique per merchant), stores a hash of the request and writes the payment locally in status `created`.
2. The provider is called with no transaction open. Our payment id is sent as the provider's own idempotency key.
3. A second transaction records the provider's id, moves the payment to `open` and stores the response under the key.

The same key with the same request replays the stored response. The same key with a different request is refused with `422`. A second request while the first is still running gets `409`.

If the provider cannot be reached, the payment stays in `created`, nothing is stored as the answer and the client gets `503`. A retry with the same key continues with the same payment and the same provider idempotency key, so the provider creates it at most once. If the provider refuses the payment, it is marked `failed` and the refusal is what a retry replays.

## Alternative rejected

Calling the provider first and writing to the database only on success. It is simpler, but a crash between the two leaves a payment at the provider that we have no record of, and nothing to retry from.

One transaction around everything was also rejected, for the connection it would hold during the provider call.

## Consequences

A payment can exist in `created` with no provider id. That state is visible, is not an error, and is what reconciliation will pick up in phase 3.

The lock lasts 120 seconds, longer than the slowest provider call (three attempts at the maximum timeout of 30 seconds). If a request is somehow still running when a retry takes the key over, it has lost: each holder of the key gets a token, the second transaction checks the token before writing anything, and a request whose token no longer matches gets `409` and writes nothing. The stored response is always built from the payment as it is in the database, not from what the request assumed.

Only `400` and `422` from the provider count as a refusal. A wrong API key (`401`, `403`) or any other status leaves the payment in `created` and stores no answer, so fixing the key and retrying works.

If the second transaction fails after the provider accepted the payment, it is retried once. If that also fails, the payment stays in `created` while the provider holds an open payment. A retry with the same key recovers it for as long as the provider remembers its idempotency key; after that, only reconciliation (phase 3) can link the two. This is a known gap.

Idempotency keys were kept indefinitely at first. They are now deleted 30 days after they were made, by the retention job, and the database itself refuses to let the worker delete a younger one ([ADR 0016](0016-retention-enforced-by-the-database.md)).

The provider's idempotency behaviour is tested against the simulator. This record was written when the provider was Mollie; [ADR 0009](0009-stripe-instead-of-mollie.md) replaces it with Stripe and refines the provider key: it is the payment id plus an attempt counter, because Stripe replays a stored server error for the same key.
