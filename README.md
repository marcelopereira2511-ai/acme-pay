# Acme Pay

A payments dashboard that runs in test mode only: a modular monolith on Google Cloud with two evaluated AI agents. It is a demonstration project. It never processes real money and never sees card data.

"Acme Pay" is a working name.

## Status

Phase 0 of 11 (foundations). There is no payment logic yet.

| Exists today                                                                      | Not built yet                                               |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Five service skeletons, each answering `/healthz`                                 | Identity, roles and row-level security (phase 1)            |
| One error format with a trace id, body limit, logs without headers or IPs         | Payments, idempotency, ledger, Mollie integration (phase 2) |
| Docker Compose stack: Postgres, Redis, Pub/Sub emulator, the five services        | Webhook inbox, outbox, refunds, reconciliation (phase 3)    |
| CI: lint, types, tests, secret scan, image scan, stack smoke test, Terraform plan | Dashboards (phase 4)                                        |
| Terraform for the Google Cloud project, written but never applied                 | Hardening, load tests, warehouse, agents (phases 5 to 9)    |

### What has and has not been verified

- Verified on the author's machine: lint, type check, unit tests and builds for the three TypeScript services and the Python service.
- Verified on the author's machine: `terraform fmt`, `terraform validate` and `terraform plan` with placeholder values (63 resources to add, Terraform 1.17.1).
- Verified on the author's machine: `docker compose up --build --wait` brings up all eight containers and the five services answer `/healthz` (Docker 29.9.3 on Windows with WSL 2).
- Verified on GitHub Actions: all five CI jobs pass, including the stack smoke test and the image scan with no HIGH or CRITICAL findings that have a fix.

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
