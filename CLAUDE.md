# Acme Pay — project state and working agreement

Read this first. It is the handoff between sessions: where the project stands,
what comes next, and the rules that every phase has followed so far.

The engineering plan lives in the owner's files as "Plataforma de pagamentos —
plano de engenharia.pdf" (29 pages, not in the repo). Its substance is
reflected here, in [README.md](README.md) and in [docs/adr](docs/adr).

## What this is

A payments dashboard in **test mode only** (no real money, no card data,
checkout hosted by the provider), built as a CV piece: modular monolith,
TypeScript + one Python service, later deployed on GCP. Three principles from
the plan apply to everything:

1. **Numbers only if measured.** Otherwise the README says "not measured yet".
2. **Synthetic data and test mode.** No customer data, no card data, no live keys.
3. **Every decision gets an ADR**, with the rejected alternative ([docs/adr](docs/adr)).

**Zero cost rule:** only free accounts. The Google Cloud account must NOT be
created until phase 6 — its 90-day credit starts at creation and is the only
window for cloud work. Phases 0–5 run entirely on the laptop via Docker Compose.

## Where the project stands (2026-11-16)

| Phase                                                              | Status                                                                         |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| 0. Foundations (repo, Compose, CI, Terraform written)              | **Done**, CI green                                                             |
| 1. Identity & isolation (JWT, roles, RLS, step-up)                 | **Done**, CI green                                                             |
| 2. Payments core (idempotency, state machine, ledger)              | **Done**, CI green                                                             |
| 2b. Provider switched Mollie → Stripe (ADR 0009)                   | **Done**, pushed; CI was 4/5 green with the stack job still running at handoff |
| 3. Webhooks & events (inbox, outbox, refunds, reconciliation)      | **Next**                                                                       |
| 4. Dashboards (three max-polish screens + login)                   | Not started — design work happens here, see below                              |
| 5. Hardening (rate limits, GDPR rights, legal texts, threat model) | Not started                                                                    |
| 6. Load tests (k6; cloud repeat inside credit window)              | Not started                                                                    |
| 7. Data (BigQuery, dbt, dashboard)                                 | Not started                                                                    |
| 8. Support agent · 9. Text2SQL · 10. Publication                   | Not started                                                                    |

Phases 0–3 with an honest README are the plan's publishable cut-off point.

181 tests pass locally (90 unit, 91 integration against real Postgres in
Testcontainers). The README's "What the tests prove" table is the contract:
keep it truthful, extend it each phase.

## How to run and verify

```bash
docker compose up --build --wait     # full stack on 127.0.0.1 (8080-8083, 8090, 3000)
npm ci && npm run lint && npm run typecheck && npm test
npm run test:integration -w @acme-pay/backend   # needs Docker running
```

Machine facts (Windows 11): Docker Desktop needs WSL2 and may need to be
started (`C:\Program Files\Docker\Docker\Docker Desktop.exe`); terraform is at
`C:\Users\Marcelo\AppData\Local\Microsoft\WinGet\Packages\Hashicorp.Terraform_*\`
(not on PATH); git bash is the shell. GitHub: private repo
`marcelopereira2511-ai/acme-pay`, CI on every push (5 jobs). Terraform is
validated and planned with placeholder values only — never applied (ADR 0004).

`.env` (git-ignored) currently holds the real Supabase project values
(AUTH_ISSUER / AUTH_JWKS_URL and the NEXT_PUBLIC_* pair; the project's signing
key is ES256, confirmed compatible). `STRIPE_SECRET_KEY` is still empty: no
Stripe account yet, so nothing has run against Stripe's real API — everything
runs against the simulator (`services/backend/src/simulator`). Mollie was
abandoned because it issues no test key without business details (ADR 0009).

## Architecture in one paragraph

npm workspaces monorepo. `services/backend` is one package with entrypoints
`api`, `webhooks`, `worker` and `provider-simulator` (one Docker image, ADR
0002), Fastify 5 + Zod 4 + pg, TypeScript run by Node 24 type-stripping (`.ts`
imports). `services/web` Next.js 16 (placeholder page only). `services/agents`
Python/FastAPI skeleton. Tenant isolation is Postgres RLS driven by
transaction-local `set_config` (ADR 0005); the app role `acme_app` cannot
bypass it, has no DELETE anywhere, and the ledger/state machine are enforced
by triggers in the DB (ADR 0008). Payment creation is idempotent in two
transactions with a lock token (ADR 0007); the Stripe idempotency key is
`paymentId:attempt`, bumped only on a confirmed replayed 500. Migrations:
plain SQL via node-pg-migrate, run by the compose `migrate` one-shot job.

## Working agreement (what every phase has done)

- Exit criteria from the plan are checked and reported honestly before closing.
- An independent **security review subagent** runs on each phase's diff; real
  findings get a reproducing/guarding test before the fix. So far it caught:
  an owner-demotion race (phase 1), a wrong-API-key-as-refusal bug, a lock
  takeover overwrite, and the idempotency bump rule (phase 2/2b).
- Mutation checks: break the code on purpose to prove a test can fail
  (documented in README).
- Conventional commits, Co-Authored-By line per the session's reminder.
- Biome formats everything; CI must be green before a phase is called done.

## Phase 3 notes (next up)

Inbox/outbox tables already exist in concept only — **not yet migrated**:
`webhook_inbox` and `outbox_events` are still missing. Stripe specifics to
build on: webhooks are **signed** (`Stripe-Signature`, verify with the webhook
secret → env `STRIPE_WEBHOOK_SECRET`, already named in `.env`) and every event
has a unique `evt_` id — the natural key for the inbox's unique constraint.
The `checkout.session.async_payment_failed` event closes a documented gap: a
`complete+unpaid` session maps to `pending` and polling alone can never move
it to `failed` (see stripe.ts comment + ADR 0009). Reconciliation must also
sweep `created` payments older than ~30 min (orphan sessions carry
`metadata.payment_id` and a 30-minute `expires_at`). Webhooks service exists
as a skeleton; the worker must be HTTP-triggered (scale-to-zero, ADR 0002).
The simulator needs to learn to send webhooks (duplicated, delayed,
out-of-order) to test the inbox.

## Phase 4 / design (owner asked: "is it too late for the design?" — No.)

No dashboard UI has been built: `services/web` renders one placeholder line.
Design starts now-ish, which is exactly when the plan scheduled it. The five
screenshots the owner has are **Manus mockups — reference for layout only**;
their data and domain terms are wrong on purpose and the plan carries a
correction list (page 20–22). Key corrections that still apply: cursor (not
numbered) pagination; neutral grey for Canceled/Expired and "Duplicate
ignored"; one transaction id shared by ledger entries; real account names
(provider_receivable / merchant_balance); no card data beyond the method; no
"Configure endpoint" button on the inbox; evals screen must show model/prompt/
test-set versions and n per category. **Reversed by ADR 0009:** the mockups'
Stripe-style ids (`ch_`, `evt_`) are now closer to correct — our provider ids
are `cs_test_…` and event ids `evt_…`; the trace id prefix is `req_`.
Style tokens (fonts Geist, 13px body, the exact palette) are in the plan and
should become CSS custom properties. Rules: tables first, all states designed,
Radix primitives, AA contrast measured, no gradients/emoji/glass.
**When building phase 4, invoke the `ui-ux-pro-max:ui-ux-pro-max` skill and
the frontend skills (`frontend-design-direction`, `dataviz` for charts) before
writing UI code.** Only 3 screens get max polish: Payment detail, Webhook
inbox, Agent evals; everything else is plain tables.

## Open items (from the plan, updated)

- Product/repo name: "Acme Pay" / `acme-pay` still provisional.
- Stripe account + test key (owner's task; registration is email-only).
- Supabase: EU region + DPA accepted — owner created the project, region not
  yet confirmed in writing; real sign-in flow untested (phase 4).
- Legal texts need a lawyer's review; retention periods to approve (phase 5).
- Proof-of-work login library: ALTCHA suggested, not decided (phase 5).
- Support hand-off screen: in evals only vs sixth screen (phase 8).
- Vertex AI model choice (phase 8/9).
