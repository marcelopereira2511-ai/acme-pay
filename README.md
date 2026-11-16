# Acme Pay

A payments dashboard that runs in test mode only: a modular monolith on Google Cloud with two evaluated AI agents. It is a demonstration project. It never processes real money and never sees card data.

"Acme Pay" is a working name.

## Status

Phase 2 of 11 (payments core). Payments can be created and paid in test mode; webhooks and refunds are next.

| Exists today                                                                              | Not built yet                                            |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Test-mode payments through Stripe Checkout, with a local simulator standing in for Stripe | Webhook inbox, outbox, refunds, reconciliation (phase 3) |
| Idempotency keys: a repeated request returns the same response, never a second payment    | Dashboards and a sign-in screen (phase 4)                |
| A payment state machine and a double-entry ledger, both enforced by the database          | Rate limits, data-subject rights, legal texts (phase 5)  |
| Token verification, five roles from the database, step-up for sensitive actions           | Load tests, warehouse, agents (phases 6 to 9)            |
| Row-level security on every table; the services connect as a role that cannot bypass it   |                                                          |
| Docker Compose stack, CI, Terraform written but never applied                             |                                                          |

### What the tests prove

Integration tests run against a real Postgres started in a container, with the real migrations and the real application role. The real Stripe client, built on Stripe's SDK, talks over HTTP to the simulator.

| Claim                                                          | How it is tested                                                                                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| A complete test payment                                        | Created open, paid by the customer in the simulator, booked as one debit and one credit sharing a transaction id                     |
| The same request twice makes one payment                       | Same key and body returns the same response; ten simultaneous requests with one key create exactly one payment at the provider       |
| The same key with a different request is refused               | `422 idempotency_key_reused`                                                                                                         |
| A status update is applied once                                | Refreshing a paid payment ten times, or ten times at once, makes one status change and one ledger transaction                        |
| The ledger always sums to zero                                 | Asserted after the tests; entries that do not balance cannot be committed, even by direct SQL                                        |
| A paid payment cannot be reopened                              | The database refuses the update; so does it refuse changing an amount or a provider id                                               |
| Paid means booked, and only paid is booked                     | A payment cannot be committed as paid without its ledger capture, nor a capture for a payment that is not paid or for another amount |
| When the provider is down, nothing is lost                     | The payment stays `created`; a retry with the same key finishes it with one provider payment                                         |
| One merchant cannot read another's rows                        | A query scoped to merchant A for merchant B's rows returns zero rows, with or without a `WHERE` clause                               |
| The connection pool does not carry a merchant between requests | With a pool of one connection, no scope is left after a request, including a failed one                                              |
| Sensitive actions need a recent second factor                  | A single-factor session and a stale two-factor session are both refused                                                              |

178 tests: 87 unit, 91 integration.

Two of these were checked by breaking the code on purpose: replacing the transaction-local setting with a plain `SET` makes three isolation tests fail, and removing the version check makes the concurrent-refresh test fail.

### What has and has not been verified

- Verified on the author's machine: lint, type check, unit and integration tests, builds, `docker compose up --build --wait` with both migrations applied (Docker 29.9.3 on Windows with WSL 2), and `terraform plan` with placeholder values (63 resources to add, Terraform 1.17.1).
- Verified on GitHub Actions through phase 1: all five CI jobs, including the integration tests, the stack smoke test and the image scan.
- Not yet verified against Stripe: every payment test runs against the simulator, which was written from Stripe's published API reference. The real client code is Stripe's own SDK, but no test key has been added yet, so no request has reached Stripe.
- Partly verified against Supabase: the project's published signing key is ES256, an asymmetric algorithm the verifier accepts. No real sign-in has been tested: tokens in tests are signed with a key pair generated for the run, shaped after Supabase's published claims reference.
- Found in review and fixed, each now guarded by a test: two owners demoting each other at the same time (phase 1); a wrong API key being recorded as the provider refusing the payment; a slow request overwriting the answer of the retry that replaced it; a malformed list cursor causing a server error; a checkout link with a `javascript:` address being accepted (phase 2).

Known gap: if the provider accepts a payment and the database write that records it fails twice, the payment stays `created` while the provider holds an open payment. Reconciliation in phase 3 closes it.

The provider was Mollie until phase 2 was finished and was then replaced by Stripe, because Mollie issues no test key without business details. [ADR 0009](docs/adr/0009-stripe-instead-of-mollie.md) records what the change cost.

No performance number has been measured. When one is, it will be listed here with how to reproduce it.

## Run it

Requirements: Docker with Compose.

```bash
docker compose up --build --wait
```

| Service            | URL                           | Role                                                |
| ------------------ | ----------------------------- | --------------------------------------------------- |
| web                | http://127.0.0.1:3000         | Dashboards (Next.js)                                |
| api                | http://127.0.0.1:8080/healthz | Payments, refunds, ledger, API keys, team           |
| webhooks           | http://127.0.0.1:8081/healthz | Receives provider notifications                     |
| worker             | http://127.0.0.1:8082/healthz | Outbox, inbox, reconciliation                       |
| agents             | http://127.0.0.1:8090/healthz | Support agent, Text2SQL agent, evaluations (Python) |
| provider-simulator | http://127.0.0.1:8083/healthz | Stands in for Stripe's Checkout API                 |

## Develop

Requirements: Node 24 and Python 3.12.

```bash
npm ci
npm run lint
npm run typecheck
npm test
```

The integration tests start their own Postgres container, so Docker must be running:

```bash
npm run test:integration --workspace @acme-pay/backend
```

```bash
cd services/agents
python -m venv .venv
.venv/bin/pip install -r requirements-dev.txt   # Windows: .venv\Scripts\pip
.venv/bin/pytest
```

## Layout

```text
services/backend   api, webhooks and worker: one package, one image, three entrypoints
services/web       Next.js dashboards
services/agents    Python service for the two agents
infra/terraform    Google Cloud infrastructure, one module per concern
docs/adr           Decision records
```

## Decisions

Every decision that shapes the system has a record in [docs/adr](docs/adr), with the alternative that was rejected.

## Infrastructure

See [infra/terraform/README.md](infra/terraform/README.md). Nothing is applied until the code is ready for the cloud ([ADR 0004](docs/adr/0004-local-first-zero-cost.md)).
