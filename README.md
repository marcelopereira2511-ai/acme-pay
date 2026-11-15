# Acme Pay

A payments dashboard that runs in test mode only: a modular monolith on Google Cloud with two evaluated AI agents. It is a demonstration project. It never processes real money and never sees card data.

"Acme Pay" is a working name.

## Status

Phase 1 of 11 (identity and isolation). There is no payment logic yet.

| Exists today                                                                                                    | Not built yet                                               |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Token verification against the identity provider's public keys, asymmetric algorithms only                      | Payments, idempotency, ledger, Mollie integration (phase 2) |
| Five roles read from the database, never from the token or the request body                                     | Webhook inbox, outbox, refunds, reconciliation (phase 3)    |
| Row-level security on every table, scoped per transaction; the services connect as a role that cannot bypass it | Dashboards and a sign-in screen (phase 4)                   |
| Step-up: role changes need a second factor verified in the last five minutes                                    | Rate limits, data-subject rights, legal texts (phase 5)     |
| Terms of Service gate, insert-only audit log, a read-only demo merchant                                         | Load tests, warehouse, agents (phases 6 to 9)               |
| Docker Compose stack, CI, Terraform written but never applied                                                   |                                                             |

### What the tests prove

Integration tests run against a real Postgres started in a container, with the real migrations and the real application role.

| Claim                                                          | How it is tested                                                                                                                  |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| One merchant cannot read another's rows                        | A query scoped to merchant A for merchant B's rows returns zero rows; so does a query with no `WHERE` clause                      |
| The connection pool does not carry a merchant between requests | With a pool of one connection, the connection has no scope left after a request, including a failed one                           |
| The pool test can fail                                         | Replacing the transaction-local setting with a plain `SET` makes three tests fail; one test sets it on purpose and shows the leak |
| Sensitive actions need a recent second factor                  | A single-factor session and a two-factor session verified too long ago are both refused                                           |
| A body cannot name a merchant or a role it should not          | `merchant_id`, `user_id` and unknown roles are rejected by the schema                                                             |
| A merchant cannot end up without an owner                      | Two owners demoting each other concurrently: exactly one succeeds, eight rounds                                                   |
| The application role cannot tamper with history                | `UPDATE` and `DELETE` on the audit log are refused by Postgres                                                                    |

88 tests: 48 unit, 40 integration.

### What has and has not been verified

- Verified on the author's machine: lint, type check, unit and integration tests, builds, `docker compose up --build --wait` with migrations applied (Docker 29.9.3 on Windows with WSL 2), and `terraform plan` with placeholder values (63 resources to add, Terraform 1.17.1).
- Verified on GitHub Actions for phase 0: all five CI jobs, including the stack smoke test and the image scan.
- Not yet verified: token verification against a real Supabase project. The tests sign tokens with a key pair generated for the test run, shaped after Supabase's published claims reference. No Supabase project exists yet.
- Found in review and fixed: a race in which two owners could demote each other at the same time. The test above reproduced it before the fix.

No performance number has been measured. When one is, it will be listed here with how to reproduce it.

## Run it

Requirements: Docker with Compose.

```bash
docker compose up --build --wait
```

| Service  | URL                           | Role                                                |
| -------- | ----------------------------- | --------------------------------------------------- |
| web      | http://127.0.0.1:3000         | Dashboards (Next.js)                                |
| api      | http://127.0.0.1:8080/healthz | Payments, refunds, ledger, API keys, team           |
| webhooks | http://127.0.0.1:8081/healthz | Receives provider notifications                     |
| worker   | http://127.0.0.1:8082/healthz | Outbox, inbox, reconciliation                       |
| agents   | http://127.0.0.1:8090/healthz | Support agent, Text2SQL agent, evaluations (Python) |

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
