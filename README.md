# Acme Pay

A payments dashboard that runs in test mode only: a modular monolith on Google Cloud with two evaluated AI agents. It is a demonstration project. It never processes real money and never sees card data.

"Acme Pay" is a working name.

## Status

Phase 5 of 11 (hardening, in progress: rate limits, security headers, step-up and the refund action done). A payment is created, paid, notified, booked, refunded and reconciled in test mode against a simulator; a Next.js dashboard reads it all through the API, with sign-in, the three polished screens the plan asks for, and plain tables for the rest.

| Exists today                                                                                                                       | Not built yet                                      |
| ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Test-mode payments through Stripe Checkout, with a local simulator standing in for Stripe                                          | A proof-of-work login (phase 5)                    |
| Idempotency keys: a repeated request returns the same response, never a second payment                                             | Data-subject rights, legal texts (phase 5)         |
| A payment state machine and a double-entry ledger, both enforced by the database                                                   | The full threat model (phase 5)                    |
| Signed webhooks stored once in an inbox and processed by a worker                                                                  | Load tests, warehouse, agents (phases 6 to 9)      |
| Refunds, full or partial, capped by the database at the payment's amount                                                           | Publishing events to Google Cloud itself (phase 6) |
| An outbox written by triggers and published to Pub/Sub (the local emulator)                                                        |                                                    |
| Reconciliation against the provider for everything without a final answer                                                          |                                                    |
| A Next.js dashboard: sign-in, payments, a polished payment detail, the webhook inbox, agent evals, team — all read through the API |                                                    |
| Design tokens as CSS custom properties (Geist, light and dark), AA contrast measured                                               |                                                    |
| Rate limits in a shared Redis; security headers and a nonce-based content-security policy                                          |                                                    |
| Token verification, five roles from the database, step-up for sensitive actions                                                    |                                                    |
| A refund action in the dashboard, behind a code from an authenticator app (Supabase MFA, called from the server)                   |                                                    |
| Row-level security on every table; three service roles, none of which can bypass it                                                |                                                    |
| Docker Compose stack, CI, Terraform written but never applied                                                                      |                                                    |

### What the tests prove

Integration tests run against a real Postgres started in a container, with the real migrations and the real database roles. The real Stripe client, built on Stripe's SDK, talks over HTTP to the simulator, and the simulator delivers signed webhooks over HTTP to the real receiver.

| Claim                                                                                | How it is tested                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A complete test payment                                                              | Created open, paid by the customer in the simulator, booked as one debit and one credit sharing a transaction id                                                                                                                                                                                                                                |
| The same request twice makes one payment                                             | Same key and body returns the same response; ten simultaneous requests with one key create exactly one payment at the provider                                                                                                                                                                                                                  |
| The same key with a different request is refused                                     | `422 idempotency_key_reused`                                                                                                                                                                                                                                                                                                                    |
| A status update is applied once                                                      | Refreshing a paid payment ten times, or ten times at once, makes one status change and one ledger transaction                                                                                                                                                                                                                                   |
| The ledger always sums to zero                                                       | Asserted after the tests; entries that do not balance cannot be committed, even by direct SQL                                                                                                                                                                                                                                                   |
| A paid payment cannot be reopened                                                    | The database refuses the update; so does it refuse changing an amount or a provider id                                                                                                                                                                                                                                                          |
| Paid means booked, and only paid is booked                                           | A payment cannot be committed as paid without its ledger capture, nor a capture for a payment that is not paid or for another amount                                                                                                                                                                                                            |
| When the provider is down, nothing is lost                                           | The payment stays `created`; a retry with the same key finishes it with one provider payment                                                                                                                                                                                                                                                    |
| One merchant cannot read another's rows                                              | A query scoped to merchant A for merchant B's rows returns zero rows, with or without a `WHERE` clause                                                                                                                                                                                                                                          |
| The connection pool does not carry a merchant between requests                       | With a pool of one connection, no scope is left after a request, including a failed one                                                                                                                                                                                                                                                         |
| Sensitive actions need a recent second factor                                        | A single-factor session and a stale two-factor session are both refused                                                                                                                                                                                                                                                                         |
| Only the provider can deliver a webhook                                              | No signature, another secret, a body changed after signing, a signature six minutes old and a live-mode event are each refused and not stored                                                                                                                                                                                                   |
| The same webhook five times changes the payment once                                 | One inbox row with a duplicate count of four, one status change, one ledger transaction; ten workers at once handle one event once                                                                                                                                                                                                              |
| Webhooks out of order end in the right state                                         | "Paid" delivered before "pending" ends paid, booked once; the late event is acknowledged and changes nothing                                                                                                                                                                                                                                    |
| A payment that never settles is marked failed                                        | The failure notification moves it to `failed`, also when it overtakes the one that said "pending"; asking the provider still says "pending"                                                                                                                                                                                                     |
| A webhook that cannot be handled does not block the others                           | It is retried, set aside after the last attempt, and the event behind it is processed in the first run                                                                                                                                                                                                                                          |
| No personal data is kept from a webhook                                              | The stored payload of an event that carried a customer email does not contain it                                                                                                                                                                                                                                                                |
| A refund never exceeds the payment                                                   | Refused by the API and by direct SQL; of ten simultaneous refunds for most of a payment, one goes through                                                                                                                                                                                                                                       |
| The same refund request twice refunds once                                           | Same key returns the same refund; ten simultaneous requests with one key make one refund at the provider                                                                                                                                                                                                                                        |
| A refund is booked exactly when it succeeds                                          | A pending refund has no ledger entries; a refund cannot be committed as succeeded without them, nor entries for one that did not succeed                                                                                                                                                                                                        |
| A status change and its event cannot disagree                                        | Every change is published once and in order; a rolled-back change publishes nothing; a failed publish stays queued and goes out later                                                                                                                                                                                                           |
| A lost webhook costs a delay, not a wrong balance                                    | With the notification never delivered, reconciliation makes the payment paid and booked; the late notification then changes nothing                                                                                                                                                                                                             |
| An unfinished refund is never sent twice                                             | Reconciliation adopts it when the provider has it and closes it when it does not; the provider's refund count does not move                                                                                                                                                                                                                     |
| The API's database role cannot touch the queues                                      | Inserting or requeueing an inbox event, reading or marking the outbox are each refused                                                                                                                                                                                                                                                          |
| The worker's database role writes one merchant at a time                             | An update with no merchant selected, or the wrong one, changes no row; it cannot change an amount, delete, or read the team                                                                                                                                                                                                                     |
| The inbox API shows a merchant only its own events                                   | Listed newest first, paginated by cursor without repeats; another merchant sees none of them, and the raw `last_error` is never in the response                                                                                                                                                                                                 |
| The dashboard's status colours follow the plan                                       | Unit tests pin grey (not red) for expired, canceled and ignored, the real account names, and money formatting                                                                                                                                                                                                                                   |
| The API limits a person, never an address                                            | A user over their budget gets `429` in the standard error body with `Retry-After`, another user does not, and 50 anonymous requests from one address are never limited, because every dashboard user arrives from the dashboard's one address. Refunds, role changes, payment creation and terms acceptance spend a smaller budget of their own |
| Every route that changes something has a budget                                      | A test lists the API's real routes: each key of the table of sensitive routes must exist, and every `POST`, `PUT`, `PATCH` or `DELETE` under `/v1` must be in the table or exempt on purpose, so a rename or a new route cannot silently fall back to the general budget                                                                        |
| The webhook receiver limits each address                                             | `429` after the budget, a separate counter per address, the health check never limited, unknown paths counted; IPv6 is grouped by /64, so one network cannot spread over many counters                                                                                                                                                          |
| A client cannot choose the address it is counted under                               | `X-Forwarded-For` is ignored unless a proxy is configured, and then exactly one hop is read: a client that invents the first entries is still counted under the address the proxy appended                                                                                                                                                      |
| The limits are shared by every instance                                              | Two API instances spend one budget per user, and two receivers one budget per address, against a real Redis                                                                                                                                                                                                                                     |
| A Redis outage fails the way each service decided                                    | The API keeps serving (token check and database rules still hold); the receiver answers `503` and Stripe retries. Tested by stopping a real Redis mid-test. A bug in working out who is calling is a `500`, never a reason to serve uncounted                                                                                                   |
| A failure of the counters logs no secret and no address                              | Only the error's code and message are logged: ioredis attaches the failed command to its errors, which holds the Redis password on a rejected login and the caller's address on a counter                                                                                                                                                       |
| Every backend response carries security headers                                      | Successful, failed, unknown-path, rate-limited and webhook responses, including `Strict-Transport-Security`; a route's own cache policy is kept                                                                                                                                                                                                 |
| Every dashboard page has a Content-Security-Policy with a fresh nonce                | The page is handed the same policy it is sent, the nonce differs on every request, and a policy sent by the client is overwritten; scripts and style elements need the nonce and `eval` is development-only                                                                                                                                     |
| The policy survives a session refresh                                                | With Supabase refreshing the session, the page still gets the policy and sees the refreshed cookie, and the browser gets it as `httpOnly`                                                                                                                                                                                                       |
| A refund is exactly the one the person typed                                         | The amount is read as text into whole minor units with no floating point (zero, extra decimals, an exponent, full-width digits, over the limit and an ambiguous comma are refused; every amount the field can start with is read back as itself); the merchant comes from the session and the currency from the payment, never from the form    |
| A refused refund is never shown as done                                              | The API answers `200` to a repeated key with the refund it already made, even a refused one; the dashboard reads which, and shows only messages written here, never the API's own text                                                                                                                                                          |
| A retry never refunds twice, or refunds something else                               | After a failure the key is kept, replaced or the form locked, depending on whether a refund may exist; the dialog keeps what was typed (it failed against the first build, which let a failed attempt turn 5.00 back into the whole remainder) and closes after every refund, not only the first                                                |
| A sensitive action sends the person to a code screen and back, never to another site | A missing second factor redirects to the code screen with the page to return to; the return address is checked at render and again before redirecting (any string over a small alphabet, up to five characters, was tried and none leaves the site)                                                                                             |
| Guessing the code is slowed per person                                               | Five wrong codes in five minutes stop the calls to Supabase and say how long to wait; one person's wrong codes do not lock out another's; a correct code starts the count again                                                                                                                                                                 |
| The code screen asks for the code and enrols an app                                  | The QR code is only ever an SVG image, the key is shown as text, a failure shows no secret and does not echo Supabase's message, and the cursor is not taken past the QR code and the key                                                                                                                                                       |

632 tests: 442 unit (168 backend, 274 web), 190 integration. The dialog and the code screen are tested in a DOM (happy-dom); everything else in plain Node.

Thirty-one of these were checked by breaking the code on purpose and watching a test fail:

- replacing the transaction-local setting with a plain `SET` (three isolation tests fail);
- removing the version check (the concurrent-refresh test);
- taking the row lock out of the inbox query (ten workers, one event);
- taking the payment lock out of refund creation (ten requests, one key);
- letting reconciliation close unconfirmed payments at any age (the payment that must be left alone);
- skipping the "pending" step of the failure notification (the out-of-order failure);
- removing the per-aggregate guard from the outbox (a later event overtaking an earlier one);
- letting the refund window ignore the provider timeout (the window-too-short config check);
- making the receiver serve when Redis is down, and making the API refuse (one outage test each);
- removing the refund budget (the ten-a-minute test and the table check);
- trusting every hop of `X-Forwarded-For` (the one-hop test);
- not grouping IPv6 by /64 (the IPv6 test);
- logging the whole store error (the test that it drops the failed command);
- dropping `Strict-Transport-Security` from the backend (seven header tests);
- no longer handing the page the policy (three proxy tests);
- allowing inline scripts in the policy (three policy tests);
- reusing request headers built before the session refresh (the refreshed-cookie test);
- the proxy matcher as bare prefixes again (the look-alike path tests);
- looking an error code up on the prototype (four tests);
- showing a replayed refused refund as success;
- not counting wrong codes;
- reusing a spent key;
- reading "1,234" KWD as 1.234;
- letting a failed refund keep its amount;
- allowing a protocol-relative path (four tests);
- on the dialog: ignoring the key the server hands back, never closing it, leaving the amount editable once locked, letting Escape close it mid-flight, never marking the amount invalid (one or more component tests each).

### What has and has not been verified

- Verified on the author's machine: lint, type check, unit and integration tests, builds, and `docker compose up --build --wait` with all four migrations applied (Docker 29.9.3 on Windows with WSL 2). In that running stack: a payment marked paid in the simulator became paid in the database through a signed webhook delivered twice (one inbox row, duplicate count one), was booked, and its events were published to the Pub/Sub emulator, with nothing but the scheduler triggering the worker.
- Verified earlier and not repeated in phase 3: `terraform plan` with placeholder values (63 resources to add, Terraform 1.17.1).
- Verified on GitHub Actions through phase 2: all five CI jobs, including the integration tests, the stack smoke test and the image scan.
- Not yet verified against Stripe: every payment, refund and webhook test runs against the simulator, which was written from Stripe's published API reference. The client code and the signature check are Stripe's own SDK, but no test key has been added yet, so no request has reached Stripe and no webhook has come from it. The error codes the simulator uses to refuse a refund are the part most likely to differ.
- Not verified against Google Cloud: events are published to the Pub/Sub emulator, which asks for no credentials.
- The dashboard was built and reviewed screen by screen in a preview build (`WEB_PREVIEW_FIXTURES=true`), which serves sample data covering every state and bypasses sign-in. AA contrast was measured for every text/background pair, light and dark. It was then checked by hand against the running stack with a real Supabase sign-in: the screens render both empty and with synthetic rows written straight into the local database (not created through the API, so this covers reading, not creating). That check found and fixed two defects the preview build could not show: the Compose file did not pass the Supabase variables to the web service, and the client dropped the `next_cursor` of every list (now guarded by `services/web/test/client.test.ts`). Not yet done: an automated accessibility and visual pass (Playwright). See [ADR 0013](docs/adr/0013-dashboard-architecture.md).
- Phase 5, rate limits and security headers: tested as listed above, with the shared budgets and the outage run against a real Redis, and reviewed by an independent security review and code review whose findings are fixed and guarded (the API's per-address limit that every dashboard user would have shared, a Redis password and caller addresses reaching the logs through ioredis errors, IPv6 networks spreading over many counters). In a browser, the production login page loads with no Content-Security-Policy violation and every script in it carries the nonce. Not yet checked: the signed-in screens under the production policy (the preview build cannot run in production mode, by design). The limit values are not measured. The right `TRUST_PROXY_HOPS` behind a real load balancer is not verified either: too low puts every caller in one counter, too high lets a client choose its own. See [ADR 0014](docs/adr/0014-rate-limits-and-security-headers.md).
- Phase 5, step-up and the refund action: tested as listed above, reviewed by an independent security review and code review whose findings are fixed and guarded (the code review blocked the first build for two defects in the dialog, a failed attempt resetting the amount and the dialog staying open after a second refund; the security review found a replayed refused refund shown as success, no per-person limit on the code check, a nonce that drifts after a refresh, an unanchored proxy matcher and a prototype lookup). In a browser, against the preview build, the dialog opens, keeps what was typed after a failure, blocks the page's scroll and a hostile return address is replaced. **Not yet verified:** the whole path with a real Supabase user and a real second factor (the first time the API would see a real token carrying the claim [ADR 0006](docs/adr/0006-step-up-from-second-factor-time.md) expects), and the signed-in screens under the production policy. Known limit: someone with only the password can add their own authenticator to an account that has none yet. See [ADR 0015](docs/adr/0015-step-up-and-refunds-in-the-dashboard.md).
- Partly verified against Supabase: the project's published signing key is ES256, an asymmetric algorithm the verifier accepts. No real sign-in has been tested: tokens in tests are signed with a key pair generated for the run, shaped after Supabase's published claims reference.
- Found in review and fixed, each now guarded by a test: two owners demoting each other at the same time (phase 1); a wrong API key being recorded as the provider refusing the payment; a slow request overwriting the answer of the retry that replaced it; a malformed list cursor causing a server error; a checkout link with a `javascript:` address being accepted (phase 2). Phase 3's two independent reviews (security and code) found no critical or high issues; their medium findings are fixed and guarded: the reconcile-refund window is now derived from the provider timeout and refused if too short; the inbox forces its deferred ledger checks immediate so one bad event cannot stall the queue; the outbox publishes a payment's events in order even after a failed publish; the webhook receiver was split onto its own minimal database role; and `last_error` is no longer readable by a merchant's role.

Known limits:

- Reconciliation looks at a bounded batch per run, oldest first. It has not been run against more unfinished payments than one batch holds.
- Across different payments, events reach Pub/Sub in no particular order (within one payment they keep their order). Each message carries its status and an id that increases with the event's time for that payment.
- A compromised API role could forge an outbox event about its own merchant (never another's). No consumer trusts the outbox yet; the triggers move to a dedicated role before the first one does, in phase 7.
- A refund the provider reports as succeeded is final here. Stripe can, rarely, fail one afterwards; that would need a manual correcting entry.
- The worker's routes are guarded by a shared token, and a webhook is acted on at the next scheduler call (two seconds locally). Both are placeholders for Cloud Run's signed identity and a direct nudge, in phase 6.

The gap listed here until phase 2 (a payment left `created` while the provider held an open checkout page) is closed: reconciliation marks it failed once that page has lapsed.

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
| worker             | http://127.0.0.1:8082/healthz | Outbox, inbox, reconciliation (called by scheduler) |
| agents             | http://127.0.0.1:8090/healthz | Support agent, Text2SQL agent, evaluations (Python) |
| provider-simulator | http://127.0.0.1:8083/healthz | Stands in for Stripe: API and signed webhooks       |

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
services/backend   api, webhooks and worker: one package, one image, one entrypoint each
services/web       Next.js dashboards
services/agents    Python service for the two agents
infra/terraform    Google Cloud infrastructure, one module per concern
docs/adr           Decision records
```

## Decisions

Every decision that shapes the system has a record in [docs/adr](docs/adr), with the alternative that was rejected.

## Infrastructure

See [infra/terraform/README.md](infra/terraform/README.md). Nothing is applied until the code is ready for the cloud ([ADR 0004](docs/adr/0004-local-first-zero-cost.md)).
