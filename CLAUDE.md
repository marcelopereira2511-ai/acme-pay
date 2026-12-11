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

**Zero cost rule:** only free accounts. The owner created the Google Cloud account in
November 2026 (less than a month before 2026-12-02); its 90-day credit is the only window
for cloud work, so the deploy should follow soon after the code is ready.

## Owner's decisions of 2026-12-02 (do not ask again)

- **Finish the project now, without stopping for the owner.** Claude builds phases 6 to 9
  and the remaining polish in one run; what is left to the owner is their own tests
  (Supabase settings, a real sign-in, the real erasure, the cloud apply and the cloud
  repeat of the load tests) and the publication.
- **Git.** Claude may commit, push, open a PR per block and merge it into `main` once CI is
  green and the security and code reviews have run. Not stacked PRs.
- **No legal texts.** Out of scope for a test-mode demo; the README says so plainly.
- **Cloud.** Claude does not touch the owner's Google Cloud account. The Terraform is
  validated and planned with placeholders, with a step-by-step for the owner to apply.
- **Phase 7.** dbt runs against a local database during development, with models written
  to stay compatible with BigQuery, which is used only at deploy.
- **Phases 8 and 9.** Code is written for Vertex AI and tested locally with a fake model;
  the real evals are the owner's to run after the deploy, and until then the README says
  "not measured yet".

## Owner's decisions of 2026-12-07 (do not ask again)

- **The cloud is not kept alive.** It stops working when the Google credit runs out and the owner will not pay to keep the app
  live. The showcase is a **recorded video** (as the owner did for an earlier agent project built with n8n, Monday and Google
  Drive), published on the portfolio, on LinkedIn and as a CV entry. So nothing is built for a long-lived deployment, and the README
  must say plainly that the cloud was applied and measured in test mode and then shut down, with a place for the video link. That
  README change was proposed and the owner did not answer: it is the default, do it (a small documentation PR). It also covers
  account erasure in the cloud: it stays off (`AUTH_ADMIN_KEY` is not set there) and the README says so.
- **No payment method anywhere.** Zero cost is strict: free accounts only. Upstash's free plan is one database and 500K commands a
  month, and the owner will not add a card to get more.
- **No accountant or lawyer.** The owner will not contact one. The README keeps its honest sentence that the retention periods are
  design choices not confirmed by a professional, and that is enough. Optional, only if the owner asks: a fresh agent with no context
  reads the README as a stranger.
- **Second Redis for the load test.** The free plan allows one database, so the owner used the free database of **another Upstash
  account of theirs**. Upstash's terms say one free account per person; the owner knows and chose it: do not reopen it. The secret
  `redis-url-load` exists in Secret Manager (created by the owner in the console, checked on 2026-12-07: a `rediss://` URL that
  authenticates, answers PING and is a different host from the real database).
- **Test payments** are Stripe's test mode only (no real money; the code refuses live keys and live events). The owner does the real
  sign-in and types the test card (`4242 4242 4242 4242`, any future date, any CVC); Claude never enters card or password data.

## Final stretch plan (decided 2026-12-07; read this first)

The owner wants every gap below built, then a real test payment, then a last audit on specifications they will give, then the
deploy and the demo video. **Order: build, real payment, last audit, deploy, record.** Do not start the audit before the owner
gives its specifications. The "Pending tasks" list after this section still holds (items 3 to 8); this plan supersedes its
item 2. State when this was written: `main` at pull request 56 (`7a343da`), branches cleaned (only `main` and `docs/threat-model`
remain; the latter holds one obsolete CLAUDE.md commit that is not in `main`).

**Decisions (do not ask again).**

- **Merges (changed 2026-12-07, later: Claude merges).** The owner authorised Claude to merge a pull request once its seven CI
  checks are green and the reviews have run and their findings are handled. Auto-merge stays off in the repository: Claude merges
  by hand with `gh pr merge`, after checking with `gh pr view <n> --json headRefOid,statusCheckRollup` that the PR head is the
  commit whose seven checks succeeded (`get_status` is cached and was stale once). One pull request per block of related work,
  branched from `main`, never stacked. Bind each PR to the monitor; Auto-fix could not be turned on (the permission classifier refused it), so look at the checks by hand.
- **B6 is the full scope:** a balance screen computed from the ledger, Stripe disputes (`charge.dispute.*`) stored and listed, and
  simulated payouts that post ledger entries, created by an owner or admin behind a recent second factor.
- **D3 is outbound webhooks:** a merchant registers a URL and receives our events (payment paid, refund) signed, with a test send,
  a delivery history and a resend; it reuses the outbox.
- **The real payment is made locally** against Stripe's real sandbox before the audit (`STRIPE_API_BASE_URL=https://api.stripe.com`
  in `.env`; the owner types the test card), and repeated in the cloud while recording, after the deploy.
- **The video.** The owner will not use their voice: text captions (as in their earlier n8n, Monday and Google Drive agent video)
  or an AI voice. Claude drives the app in the browser and explains it while the owner watches; the sign-in, the authenticator
  code and the card are the owner's to type.

**Defaults taken without asking (the owner may veto; each gets its ADR).**

- **D2, e-mails:** no external provider (zero cost): in-app notifications and an e-mail outbox with a provider-agnostic sender that
  only logs; a real provider only if the owner makes a free account later.
- **A3 (invitations), A2 (authenticator recovery) and the existing erasure** all need the Supabase admin key (`AUTH_ADMIN_KEY`),
  held only by the API and used after a recent second factor. They are built and stay off when the key is not set, which is the
  cloud's state by the owner's decision of 2026-12-07; the owner decides at deploy whether to set it there.
- **A2:** recovery codes made when the authenticator is enrolled (stored hashed, one use each), spent together with a password
  sign-in to remove the factor through the admin API, so the person enrols again.
- **A5:** an account with no merchant can create its own and becomes its owner (sign-up is off, so only invited people exist).
- **B3:** a review queue for payments that failed here and that the provider says were paid, with an acknowledgement and a note
  (the `rechecked_at` mark ADR 0018 named). It never reopens a failed payment: ADR 0018 rejected that.

**The gaps** (found on 2026-12-07 by reading the dashboard's pages and the API's routes; sizes are estimates). The owner hit the
first one on 2026-12-05: the Supabase recovery e-mail's link signs the person in, and the dashboard has no new-password form.

| #   | Gap                                                                                                                                             | Today                                                                                                                 | Size |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---- |
| A1  | Set a new password: a forgot-password link on the login page, a new-password page for the recovery session, change password in the account page | the link signs the person in and stops; nothing in `services/web` calls `resetPasswordForEmail` or `updateUser`       | M    |
| A2  | Recover the account when the phone with the authenticator is lost                                                                               | nothing                                                                                                               | M-L  |
| A3  | Invite a person, who accepts                                                                                                                    | sign-up is off; people are made in Supabase's panel and given a `memberships` row by SQL                              | L    |
| A4  | Team management: change a role, remove a member                                                                                                 | `PATCH /v1/team/:userId` exists; the Team page is read-only and there is no remove route                              | M    |
| A5  | Create a merchant                                                                                                                               | `GET /v1/merchant` only; the demo merchant is made by SQL                                                             | M    |
| B1  | Create a payment in the dashboard                                                                                                               | `POST /v1/payments` only, with a token; the dashboard has no create call                                              | M    |
| B2  | Filter and search payments                                                                                                                      | the list takes a cursor and nothing else                                                                              | S-M  |
| B3  | Resolve "failed here, paid at Stripe"                                                                                                           | an alert and "a person decides" (ADR 0018), with no screen                                                            | M-L  |
| B4  | Retry webhook rows that failed                                                                                                                  | the inbox page and `GET /v1/webhooks/inbox` are read-only                                                             | M    |
| B5  | CSV export of payments, ledger and reconciliation                                                                                               | only the personal-data export                                                                                         | M    |
| B6  | Balance, payouts, disputes                                                                                                                      | none                                                                                                                  | L    |
| C1  | Screens to ask the support agent and Text2SQL                                                                                                   | `POST /v1/support/questions` and `/v1/reports/questions` exist, with evals; the dashboard shows only the eval results | M-L  |
| D1  | Audit log viewer                                                                                                                                | entries are written; no route reads them (F8)                                                                         | M    |
| D2  | E-mails and notifications                                                                                                                       | no sender at all                                                                                                      | M-L  |
| D3  | Outbound webhooks                                                                                                                               | none (the Webhook inbox is for Stripe's events)                                                                       | L    |
| D4  | The README's Compose table says the API has "API keys"                                                                                          | there is no API-key feature: fix the text                                                                             | XS   |

**Suggested blocks.** A block may be more than one pull request when one would be too large to review; nothing is stacked, so a
pull request that needs another's code waits for its merge.

1. **PR 0, docs:** this section, and D4.
2. **Block 1, identity:** A1, then A4, A5, A3, A2.
3. **Block 2, payments:** B1, B2, B5, B4, B3.
4. **Block 3, operation:** D1, D3, D2.
5. **Block 4:** C1, then B6 (it needs its own ADR, migrations and ledger rules).

**Where the final stretch stands (updated 2026-12-10, written for the next session; read it before anything else).**

**HANDOFF OF 2026-12-10 (LATE): START HERE.** The owner reply language is **Portuguese**; the owner wants click-by-click steps for anything of theirs, never a secret in chat, and Claude to go on without interruptions and ask only when their intervention is needed.

_State._ `main` is at PR 95 (`73750f0`, merged on 2026-12-10 with its seven checks green on the head commit; two checks had failed once on a GitHub outage, a 503 from the API and a 504 on a release download, and passed on a rerun with `gh run rerun <id> --failed`). **R1 is done** (ADR 0046, G9, the AI budget in `services/backend/src/api/ai-budget.ts`, `maxOutputTokens` and the token-count log in `services/agents/src/agents/vertex.py`): three independent reviews, 15 mutations caught against verified baselines. Nothing is in flight in the repository. Dependabot's PRs 88 and 89 are open and are not Claude's work: look at them later, one at a time, with the audit gate in mind. The local Docker stack still runs images built from `main` at PR 87 (without R1): `docker compose up -d --build --wait` brings it level (it also migrates). A Docker Desktop restart stops `postgres`, `redis`, `pubsub` and the `stripe-listen` container: run `docker compose ps -a` and start them (`docker compose up -d postgres redis pubsub`, `docker start stripe-listen`). **The next ADR is 0047.**

**GUIDED TOUR DONE (2026-12-11), in the owner's Chrome, on the cloud: the whole record is `docs/guided-tour-results-2026-12-11.md`.** All 14 steps of `docs/guided-tour.md` were walked. Worth knowing: the **first refund at Stripe's real sandbox succeeded**; a real dispute (card `4000 0000 0000 0259`) arrived and was booked (`Taken by disputes` 12.00); a payout of 10.00 went through and one above the balance was refused; the endpoint validator and the invitation refusal were seen; the data export has only the owner's data. **One defect found and fixed: PR 103 (merged, `eb497eb`): the detail page of a disputed payment failed** (needs a redeploy to show in the cloud). **One open, unexplained: the API was killed once for memory (641 MiB over 512 MiB), not reproduced**; the proposal is `memory = 1Gi` for the api in Terraform, the owner's decision. The owner's cloud account has **no recovery codes** and recovery is off in the cloud: the authenticator phone must not be lost before the video. **Next: the redeploy (the owner runs the `deploy` workflow), then the video** (specifications not yet given; text captions, no voice). Not done on purpose: PR 100 (`cross-spawn`, from 2026-12-13) and shutting the cloud down (after the video).

**SLOW LOADING (2026-12-11, after the tour): measured and fixed in code, not yet applied.** Warm, the dashboard answers in 0.1 s and the API in 0.05 s; **cold starts of 10 to 13 s** were the slowness (every service `min=0`; the default startup probe checks every 10 s, so a server ready after 3 s waited for the next check). ADR 0048 (the next ADR is 0049): probe every second, startup CPU boost, `warm_services` (empty by default) and `memory_by_service` in Terraform; the owner sets `warm_services = ["web","api"]` and `memory_by_service = { api = "1Gi" }` in `prod.tfvars` for the demo days (about US$ 23 a month, an estimate from Google's page) and applies. Also found: GitHub's Dependabot shows 7 open alerts (3 `cross-spawn`, which PR 100 fixes from 2026-12-13; 2 `minimatch` and 2 `glob`, moderate); see the section below. **PR 105 (the cold-start change) and PR 106 (the phone view) are merged (`main` at `aaa86c3`); the apply of PR 105 is the owner's and was not done.** The Dependabot alerts: the 3 `cross-spawn` wait for the owner's date (PR 100, 2026-12-13 to 20, with the entry in `audit-exceptions.json`); the 2 `glob` and 2 `minimatch` "runtime" alerts all come from `node-pg-migrate@9.0.0` (the migration tool; its patterns are fixed in code) and go with `node-pg-migrate` 9.0.1, which Dependabot should propose from about 2026-12-17 (an npm `overrides` removed `glob` from the tree and was reverted). **The phone view (375 px), PR 106:** the navigation was 2 px wide (a phone user could not leave the first screen) and the page scrolled sideways up to 573 px because `.sr-only` text escaped a clipped table; fixed, guarded by `e2e/mobile.spec.ts` (17 tests, both themes). Open: touch targets under 24 px (CSV links 15 px, table links 17 px, copy buttons 20 to 22 px; WCAG 2.2 criterion 2.5.8), the keyboard reaches the navigation before the account under 900 px (the account is above it on screen), and nothing was seen on a real phone. See the end of `docs/guided-tour-results-2026-12-11.md`. CI note: a backend integration job failed three times on Docker Hub (`failed to fetch oauth token`, HTTP 500) and passed on the fourth try.

**DEPLOY DONE (2026-12-11).** The cloud runs `main` at `3978a79` (all five services on its images, migrations 0011 to 0021 applied by the cloud's `migrator` without error, the two new scheduler tasks answering 200, the five `charge.dispute.*` events on the Stripe endpoint, the dashboard's address in Supabase's redirect URLs). The owner signed in, accepted the terms and created their merchant in the cloud, and **a first 12.00 EUR test payment went `Paid` in the cloud** with the webhook answered 200 and no errors in any service. `docs/deploy-runbook.md` was corrected from what went wrong (the quoting of `-target` and the old clipboard command in PowerShell 5.1, the console not creating the secret's version, and the order of the first service apply: a service updated before the secret has a value stays on its old revision and Terraform then says "No changes"; see the runbook's section "O que aconteceu a 2026-12-11"). **Next, in the owner's order: the guided tour in Claude in Chrome (`docs/guided-tour.md`), then the video.** Dependabot's PRs 88 and 89 are left until after the video, on purpose. The owner's pending items are unchanged (S1, A2, the Vertex quota, the `.tfplan` files, `cross-spawn` between 13 and 20 December).

**A1 UPDATE (2026-12-11): built in PR 97 and the live check is DONE.** With a real sign-in and `SESSION_MAX_AGE_SECONDS=900` on the local stack: a session older than 900 seconds got the sign-in form with the notice, no loop; and after the token expired and was renewed (new token 1 second old) the `amr` `password` time was still the original sign-in's (3761 seconds old), so the anchor is right (ADR 0047, threat model A24 now Mitigated). The temporary log was removed and the local `.env` line too. **The next ADR is 0048.** What is next: the deploy together with the owner (`docs/deploy-runbook.md`, step 3 now also wires `SESSION_MAX_AGE_SECONDS`), then the guided tour, then the video.

_Task A1, the maximum age of a session (its own PR, branched from `main`; ADR 0047; no migration)._ The design, as built:

- `auth/identity.ts`: `Identity.sessionStartedAt` is the **earliest** `amr` timestamp of any method (a session begun by an e-mailed link has no `password` entry, so do not use that one). `createTokenVerifier` takes `maxSessionAgeSeconds?` and `now?`. **After** the signature check passes (so a forged token learns nothing), a token whose session is older than the limit, or that has no `amr` at all, is refused with `HttpError(401, "session_expired", ...)`; the existing catch-all that turns every failure into the generic `unauthenticated()` must not swallow it (compute the verdict outside the `try`). Unset: no limit (the load tests mint tokens, leave them alone).
- `api/config.ts`: `SESSION_MAX_AGE_SECONDS`, optional integer, 900 to 2,592,000, **required when `RUNTIME=cloud`** (the same pattern as `requireWebhookSigningKeyInCloud`); `dependencies.ts` passes it. Compose: `SESSION_MAX_AGE_SECONDS: ${SESSION_MAX_AGE_SECONDS:-43200}` on `api` (the CI smoke test only calls `/healthz`, so it is safe). Terraform: a variable `session_max_age_seconds` (default 43200) and `SESSION_MAX_AGE_SECONDS = tostring(...)` in the `api` service `env`; **update `docs/deploy-runbook.md` step 3**: the new api image will refuse to start in the cloud without it, exactly as with `WEBHOOK_SIGNING_KEY`, so it is wired in the same targeted apply before the deploy workflow.
- `services/web`: `lib/api/client.ts` `SessionExpiredError extends UnauthorizedError`, chosen in `unauthorizedFrom` when the code is `session_expired`; `app/(auth)/login/page.tsx` already asks the API (`getMe()`), so an expired session shows the form (**no redirect loop**); catch `SessionExpiredError` before `UnauthorizedError` and show a `role="status"` notice ("Your session ended after a long time. Sign in again."). Every other caller of `UnauthorizedError` keeps working.
- Tests first: `test/identity.test.ts` (start = earliest `amr`; within, exactly at and over the limit; a refreshed token keeps the old start; link session with no `password`; no `amr` is refused; no limit configured changes nothing; the code is `session_expired` only after a valid signature), `test/api-config.test.ts` (bounds; required in the cloud; the existing cloud fixtures need the variable), `test/server.test.ts` (an old token on `/v1/...` answers 401 `session_expired` before the database; a fresh one gets past the hook), `helpers/tokens.ts` (a verifier factory with the same keys), the web client and login page tests. Then mutations (verified baseline, strict `N failed`), the three reviews, ADR, threat model (a new W or A entry and the header), README row, this file.
- **Live check that matters (an assumption of the design, taken from Supabase's documentation, not seen):** that a real token's earliest `amr` timestamp is the **original** sign-in and does not move when the token is refreshed. Prove it with the owner: after the A1 code is on the local stack, set `SESSION_MAX_AGE_SECONDS=900`, rebuild, and have the owner reload `/payments` with their existing session (signed in hours ago): it must show the sign-in form with the notice. If it does **not**, the timestamps move on refresh and the design needs another anchor (say so in the ADR and stop).

_The rest of the plan, in the order the owner chose_ (decisions of 2026-12-10): fix **R1 and A1** (above), **then the deploy together with the owner** (`docs/deploy-runbook.md`; the order matters: secret, its value pasted by the owner into the console with no newline, a targeted apply of the three services, then the `deploy` workflow, then the full apply; add the five `charge.dispute.*` events to the cloud's Stripe endpoint; Supabase redirect URL; the owner accepts the terms and creates their merchant in `/no-merchant`), **then the guided tour** in Claude in Chrome (`docs/guided-tour.md`; the owner types the sign-in, the authenticator code and the card; local runs on the read-only demo merchant), **then the video** (the owner has not yet given its specifications and will; text captions, no voice; the real Stripe payment is only a confirmation). **Waiting on the owner:** S1 (their yes to turn on GitHub secret scanning, push protection and Dependabot security updates, via `gh api`); A2 (read and set the Supabase password minimum, requirements, JWT lifetime and session time-box, click by click); a Vertex AI quota for the project (the one ceiling across all accounts); rotate the test account's password; the 7 stale `.tfplan` files (undecided, left); confirm the price of the two new Scheduler jobs (about 0.20 USD per 31 days, from Google's page, see `infra/terraform/README.md`); between 2026-12-13 and 2026-12-20 `npm update cross-spawn` and delete its entry in `audit-exceptions.json` (the exception expires on the 20th and CI then fails). **Open and not fixed:** R2/A3 and the other lower findings of `docs/security-audit-2026-12-10.md`.

**To start a new session:** read this section, then `git status` and `git log --oneline -5` (`main` should be at the merge of PR 85 or later, or at a later documentation PR). Nothing is in flight: `main` is clean and every branch is merged and deleted. Docker Desktop must be running for the backend integration tests (`docker info`). The working agreement under "What every pull request carries" and "How the pipeline ran" is unchanged: reviewers (security, TypeScript or React, and a database review for any migration, which must run the migration as a NOSUPERUSER owner) read from git objects, every finding is checked against the sources, the PR is merged by hand only with its seven checks green on the head commit.

Merged into `main` so far (PR 67 was the handoff and **PR 68 was A3b**): PR 58 (this plan and D4, by the owner), 59 (the rule that Claude merges), 60 (**A1**: forgot-password, new-password page, change password; ADR 0029, W13 to W15), 61 (**A4**: team management; ADR 0030, migration 0011), 62 (handoff), **63 (B2: filter and search payments; ADR 0031, A16)**, **64 (D1: audit log viewer at `/audit` for owner and admin, nav by role; ADR 0032, A17, `keyset-cursor.ts` shared by the payments and audit lists)**, **65 (A5: a person with no merchant creates their own through the database function `create_first_merchant`; migration 0012, ADR 0033, A18; `/no-merchant` is now a form)** and **66 (A3a: invitations, the API side: migration 0013, `accept_invitation`, routes under `/v1/invitations` and `/v1/me/invitations`, `inviteUser` in `identity-admin.ts`; ADR 0034, A19)**. Block 2 followed on 2026-12-09, one pull request each: **70 (A2: authenticator recovery with recovery codes; migration 0014, ADR 0036, A20 and W17)**, **71 (B1: create a payment in the dashboard; ADR 0037, W18)**, **72 (B5: CSV exports of payments, the ledger and a reconciliation; migration 0015, ADR 0038, A21 and W19)**, **73 (B4: send a failed webhook back to the worker; migration 0016, ADR 0039, A22 and W20; the worker now writes the merchant on a failure it could attribute, which a failed row never had)** and **74 (B3: the review queue for payments that failed here and were paid at the provider; migration 0017, ADR 0040, A23 and W21; acknowledging asks a recent second factor)**. So **A1 to A5, B1 to B5, D1 and D4 are done**, each with its three reviews (security, TypeScript or React, and a database review for migrations), mutation checks and, for the screens, the CI accessibility job. Counts after PR 74: web 75 files and 1,112 tests, backend 23 unit files with 419 tests and 23 integration files with 664 tests, the audit script's 27 and the Python 408; the threat model has 114 entries (A23 and W21 are the last of theirs); **the next ADR is 0042 and the next migration 0019** (0041 and 0018 are D3's); the README on the D3 branch says "117 entries" (O1, O2 and O3 are TB12's).

**What is left, in this order** (nothing is in flight: `main` is clean and every branch is merged and deleted):

1. **A3b, the dashboard for invitations: done in PR 68** (ADR 0035, W16; the reviews found and fixed a double-submit that would have sent two provider e-mails, stale or mis-attributed messages, missing focus and announcements, a Team page that broke when the pending list could not be read, and a `/no-merchant` that hid a lost session): the invite form and the pending list on the Team page, `/invitations` for the invited person (route group `(account)`), `/welcome` where the invitation e-mail's link lands (token hash with `type=invite` only, `INVITE_FLOW`), `/no-merchant` pointing to the invitations, `lib/invitation-actions.ts`, `lib/invitation-errors.ts`, one `mutate()` helper in `lib/api/client.ts`. **Not verified against real Supabase, and the owner's to do:** change the project's e-mail template for invitations to `SITE_URL/auth/callback?token_hash={{ .TokenHash }}&type=invite` (with the default template the tokens arrive in the address's fragment and the page cannot work), then try the whole path with a real address (invite, e-mail, password, accept), and check what the provider's recovery e-mail is for an invited account that was never confirmed (it must be a `recovery` link, or that person cannot get in).
2. **A2, authenticator recovery: done in PR 70** (ADR 0036, migration 0014, A20 and W17): recovery codes made when the authenticator is enrolled, stored hashed, one use each, spent together with a password sign-in to remove the factor through the Supabase admin API (needs `AUTH_ADMIN_KEY`, off in the cloud, so recovery is off there). **Not verified against real Supabase, and the owner's to do:** the admin factor endpoints and the `password` entry that a recovery sign-in leaves in the token's `amr` (ADR 0036 takes both from documentation).
3. **Block 2 (payments): done** (PR 71 B1, 72 B5, 73 B4, 74 B3). Not tried in a real spreadsheet: the formula defusing of the CSV files (ADR 0038). Not verified in a real browser: that the acknowledge form and the retry button announce and move the focus when the server action's answer arrives together with the refreshed page (they act on the answer, not on a render, so nothing depends on the order; ADR 0039 and 0040).
4. **Block 3 (operation): done on 2026-12-09 and 10.** **D3, outbound webhooks** (ADR 0041, threat model TB12 O1 to O4 and W22) in four pull requests: 76 (the delivery core), **77** (migration 0018, the worker's `/tasks/deliveries`, retention, the signing key; after two review rounds: an out-of-range HTTP status no longer stalls the queue, the times of a delivery are the database's, the fan-out locks endpoints and never costs a payment its transaction, a run sends several deliveries at once and leaves an endpoint that timed out alone for the rest of the run), **78** (the eight routes under `/v1/webhook-endpoints` and `/v1/webhook-deliveries`, owner and admin, a second factor for create, change, rotate and delete, the secret shown once, the audit log holds the host and never the path) and **79** (the dashboard `/endpoints` and `/endpoints/[id]`: the secret lives only in the page's memory, rotate and remove ask in place; the accessibility job caught the label-in-name rule). **D2, notifications and e-mails** (ADR 0042, TB13 M1 and M2): **PR 80** (migration 0019, `/tasks/emails` with a sender that only logs and records `logged`, never `sent`, no mail provider by the owner's zero-cost decision; routes under `/v1/notifications`; `/notifications` and the unread count in the navigation; retention 90 and 30 days; the export). Not verified, and the owner's: nothing here has run as a migrator that is not a superuser against a real cloud (the first apply is that run, as for 0012, 0013, 0018 and 0019); a real e-mail was never sent; the dashboard screens were checked by axe and component tests, not with a real sign-in or a screen reader. Counts after PR 80: backend 677 unit tests and 853 integration, web 1,268 tests; the threat model has 121 entries; **the next ADR is 0044 and the next migration 0020**.
5. **Block 4: done on 2026-12-10.** **C1** (PR 82: `/support` and `/reports`, ADR 0043, W23) and **B6** in two pull requests: **84** (the backend: migration 0020, ADR 0044, threat model TB14 B1 to B3; `GET /v1/balance`, `POST` and `GET /v1/payouts`, `GET /v1/disputes`; a payout is a simulated ledger movement refused above the balance by an advisory lock and a trigger, a dispute event only names the dispute and the worker books what `getDispute` answers; the ledger CSV gained `payout_id` and `dispute_id`, the personal export has `payouts_requested`) and **85** (the dashboard: `/balance` with a payout dialog for owners and admins, `/disputes`, navigation by role, `payout.created` in the audit filter; ADR 0045, W24). **Every gap of the table (A1 to D4) is built.** Counts after PR 85: backend 685 unit and 916 integration tests, web 91 files and 1,449 tests; the threat model has 126 entries; **the next ADR is 0046 and the next migration 0022** (0021 corrected the dispute id prefix, see item 6). Not verified, and the owner's or next: disputes were exercised against the simulator and a scripted Stripe client and, on 2026-12-10, twice at Stripe's real sandbox (item 6); what no test at Stripe has shown is a dispute that is won, lost or closed, evidence, a warning that escalates and `funds_reinstated` (the sessions list is read from documentation, and `warning_closed` is taken as final); the payout dialog was not opened in a real browser against a running API; a payout whose answer never came, retried after the second factor lapsed, loses the dialog's key through the code screen, as a refund does (ADR 0045); refunds and disputes can take the balance below zero after a payout (ADR 0044); the migration was run as a NOSUPERUSER owner only in the database review's throwaway Postgres, not in a cloud. Known second barrier no test shows working: the payout list's own `WHERE merchant_id` behind row-level security.
6. **The real payment: done locally on 2026-12-10** (the owner typed the cards; Claude drove the rest). The stack ran with `STRIPE_API_BASE_URL=https://api.stripe.com` and the Stripe CLI as a **Docker container** (`stripe/stripe-cli`, `listen --forward-to http://webhooks:8080/webhooks/stripe` on the Compose network; the laptop's `stripe.exe` is blocked by the App Control policy; its `whsec_` goes in `.env`). Three payments were created from the dashboard: a 50.00 EUR one with `4242...` went `created`, `open`, `paid` (by webhook) with a balanced `payment_captured`; two with the disputed card `4000 0000 0000 0259`. **The first dispute was refused by the reader**: Stripe's dispute ids begin `du_`, the code (from documentation) only read `dp_` (fixed in the PR `fix/dispute-id-prefix`: migration 0021, `DISPUTE_ID`, the simulator; ADR 0044's addendum; threat model TB14). The second dispute (35.00 EUR) was booked once and balanced (`dispute_withdrawn`), the dispute event having arrived before the payment's own (booked on the second attempt). The two events of the first dispute stay `received` and failing in the local database (the receiver keeps only `{id, object}` of an event its reader refused, so neither a fix nor a retry can re-read them). **Not done:** a refund at Stripe's real sandbox, a won or lost dispute, the dashboard's `/balance` and `/disputes` seen by Claude with a real sign-in, the same in the cloud. **Next, as the plan says:** the owner's audit specifications (do not start the audit before the owner gives them), the deploy and the recorded video (the real payment is repeated in the cloud while recording). The fix is in `main` (PR 87).
7. **Dead-code check, asked for by the owner (2026-12-10; the owner's worry is that an AI keeps the old version beside the new one): done.** Method, with no new tool downloaded (the dependency policy has a 14-day cooldown): an import graph of `services/backend` and `services/web` (every file, every export, test-only imports), CSS module classes, Python definitions, Terraform variables and locals, `package.json` and `requirements` against what the code names, comments that admit legacy, and file names such as `old` or `v2`. **Result: very little.** No orphan file (the only files nobody imports are service entry points, the login's PBKDF2 worker that Next bundles by URL, and `next-env.d.ts`); no old version kept beside a new one; no unused CSS class, Python definition, Terraform variable or dependency (four npm and two Python hits are peers or command-line tools: `@supabase/supabase-js` and `react-dom` for `@supabase/ssr` and Next, `@testing-library/dom` for the React library, `@biomejs/biome` which only `scripts/biome-docker.sh` runs, and `dbt-core` and `dbt-duckdb` which the warehouse runs as the `dbt` command). Removed: three icons nobody used (`SearchIcon`, `ReceiptIcon`, `RefreshIcon`). Left on purpose: 119 exported types and constants that only their own file uses (a style, not an obsolete version), and `get`/`set` of the proof-of-work store, which the ALTCHA library's interface requires. **GitHub:** open pull requests 88 and 89 are Dependabot's. Remote branches `docs/handoff-2026-12-08` (merged, nothing in it that `main` lacks), `docs/final-stretch-plan-2026-12-07` (one commit, 4 of its 5 new lines already in `main`) and `docs/threat-model` (one commit, the obsolete CLAUDE.md rewrite) are stale; **they were not deleted** (the owner decides). **On disk, outside Git:** seven Terraform plan files of 2026-12-04 in `infra/terraform/` (`fix`, `fix2`, `full`, `prod`, `step3`, `step7`, `vertex`; `.tfplan`), ignored by Git and stale (a plan embeds the values it was made with); also not deleted. To repeat the analysis, the scripts were throwaway: write an import graph again, small. Done in PR 90.
8. **Deploy preparation (2026-12-10): written, nothing executed.** `docs/deploy-runbook.md` (owner's steps, in Portuguese), from a read-only `terraform plan -var-file=prod.tfvars -lock=false` (the laptop's `gcloud` is logged in and Terraform is installed): **7 to add, 3 to change, 0 to destroy** (the scheduler tasks `deliveries` and `emails`, the secret `webhook-signing-key` with two accessors, the `member_removed` alert; `api` and `worker` gain `WEBHOOK_SIGNING_KEY`, `web` gains `SITE_URL` and loses `SECRETS_REFRESHED_AT`). **The order is not the obvious one, and a review caught the obvious one failing**: the new api and worker images require `WEBHOOK_SIGNING_KEY` at start in the cloud, so (1) apply `-target=module.secrets`, (2) the owner pastes a canonical base64 32-byte value into the console (a trailing newline makes the service refuse to start), (3) a targeted apply of the three services to wire the variable (the image is under `ignore_changes`, so only new revisions of the old image appear; in PowerShell 5.1 the targets are written `'-target=module.service[\"api\"]'`, tested with `plan`), (4) the `deploy` workflow, (5) the full apply for the scheduler tasks and the alert. Also in it: the cloud's Stripe webhook endpoint was made with seven event types and **must be given the five `charge.dispute.*` types** or disputes never arrive; the owner needs no SQL to get a merchant (sign in, accept the terms, `/no-merchant`); the signing key must not be rotated once endpoints exist; the Cloud Scheduler cost of two more every-minute tasks is **not confirmed** (five tasks already exist, above the free ones; it comes out of the 90-day credit). Not tried: the first migration run by the cloud's `migrator` (0012, 0013, 0018 and 0019 are where an owner-policy mistake would show).
9. **Guided tour (2026-12-10): `docs/guided-tour.md`**, the script of a Claude-in-Chrome session that opens each tab in the sidebar's order, says what should be seen and which actions the role has, runs a live test and shows the result (the owner types the login, the authenticator code and the card). Facts it rests on: the local session runs on the **demo merchant, which is read-only for invitations, team and endpoints** (`demo_read_only`), so those tabs can only be shown locally; the support assistant and "Ask the data" need a model (none locally, Vertex AI in the cloud); the first refund at Stripe's sandbox is untried and the tour says so. **Not the video**: the owner will give the video's specifications later, and nothing for it is written.
10. **Waiting on the owner** (none of this blocks the rest): confirm whether the five checks of the video the owner showed on 2026-12-10 (secrets; authentication; database table by table; inputs, namely SQL injection, XSS and file upload; rate limiting of routes that cost money) **are the audit's specifications** (they look like it, but the plan says do not start the audit before the owner gives them, and this was not confirmed); decide whether to delete the three stale remote branches and the seven stale `.tfplan` files (item 7); do the deploy (item 8); give the video's specifications. **The order the owner chose:** deploy, then the guided tour in Chrome, then the video; the real Stripe payment in the video is only a confirmation. **Update (later on 2026-12-10): the owner confirmed the five checks are the audit, and the three stale remote branches were deleted at their request** (the seven `.tfplan` files were not mentioned and were left).
11. **Final audit (2026-12-10): done, read-only; report in `docs/security-audit-2026-12-10.md`.** The owner's five points: secrets, authentication, database, inputs, rate limiting. Clean: no real secret in the code, the 266 commits or the tracked files; every one of the 51 API routes answers 401 without a valid token (also `alg: none`), and the worker, receiver, agents and every dashboard page are closed; no cross-tenant read or write found as `acme_app` in 19 write attempts and 17 tables (rolled back); no SQL injection, XSS, file upload or SSRF found (41 hostile queries at the Text2SQL guard, 66 SSRF cases, the redirect filter). **Open, medium:** **R1** the AI routes have no daily cap per user or merchant and the model call sets no `maxOutputTokens` (an order of magnitude of hundreds of dollars a day per account **if the 10 a minute limit is reached**, an estimate on unmeasured token counts and **not** a worst case, so log `usageMetadata`; the reports route also lacks the one-question-at-a-time guard that the support route has); **A1** no maximum or idle session age in the app; **A2** the Supabase project's password policy and token lifetime were never read (the owner's to read and set); **S1** GitHub secret scanning, push protection and Dependabot security updates are **off** on the public repository (changing it needs the owner's yes). Lower: the API's per-user limit fails open when Redis is down (it includes the AI routes), the agents service needs its token only outside the cloud. **What it did not examine** is listed in the report (Supabase settings, the deployed cloud's IAM, real cookie flags in a browser). Nothing was fixed in that PR. The owner then chose **R1 and A1**: R1 is PR `fix/ai-budget` (ADR 0046, G9; a daily allowance per person and merchant in Redis that refuses when Redis is down, one question at a time across instances, `maxOutputTokens` 4096, token counts logged; **not run against the real Vertex**), A1 follows in its own PR. **The next ADR is 0047** (A1 will take it).

**Known gaps written down by the reviews, to close when the work reaches them:** the erasure, export and retention do not cover resolved invitations (ADR 0034); the owner policies of the database functions of 0012 and 0013 are written for a migrator that is not a superuser and are not exercised by tests (they migrate as a superuser): the first apply in a cloud is where they would show; the dashboard has no screen to read an account's invitations other than the planned `/invitations`; sign-up must stay off (ADR 0033 and 0034 depend on it); the real Supabase admin `invite` call was never made; failed webhook rows from before PR 73 carry no merchant and nobody but the operator sees them, as do failures before an event could be tied to a payment (ADR 0039); a taken-over worker can open review findings without provider evidence and a service role cannot remove one, an acknowledgement is final with no amend path, and the note is free text kept ten years while the audit entry that names who wrote it is kept five (ADR 0040).

**The owner's live checks, none done** (A1): add the dashboard's address (the `SITE_URL` value) to Supabase's redirect URLs; ask for a reset from the sign-in page with the test account and read what Supabase answers for a recovery session of an account that has an authenticator (ADR 0029 takes that from documentation); optionally change the recovery e-mail template to a link to `SITE_URL/auth/callback` with `token_hash` and `type=recovery`. (A4): with a real sign-in, change a role and remove a throwaway member.

**How the pipeline ran, to repeat it.** Tests first and seen to fail; the code; mutation checks (break the control on purpose, the right test fails: copy the file, change it, run, put it back); `tsc --noEmit`, the whole suites, Biome (`sh scripts/biome-docker.sh check --write <files>`); commit and push; two reviewers in the background, told to read **only from git objects** (`git show <sha>:<path>`) so that the working tree can change meanwhile; **check each finding against the sources and the installed packages before fixing it** (every review so far found real overclaims, and one found a real leak); fix with a test; the pull request; then `gh pr view <n> --json headRefOid,statusCheckRollup` once the checks have had time (no polling loop), and `gh pr merge <n> --merge --delete-branch --match-head-commit <sha>` after switching away from the branch.

**Things found the hard way in this stretch.**

- **A schema that reads the API's answer must not lag behind the database it comes from** (found by the guided tour in the cloud, 2026-12-11). The dashboard's `ledgerEntrySchema` accepted only `payment_captured` and `payment_refunded`; B6 (migration 0020) added `payout_paid`, `dispute_withdrawn` and `dispute_reinstated` to the database and not to the dashboard, so the page of **any payment with a dispute** answered "Something went wrong" while the API answered 200 (the web log says `ZodError ... ledger_entries.2.kind`). Every test passed, because no fixture had a disputed payment. `test/ledger-kinds.test.ts` now compares the schema with the latest `ledger_transactions_kind_check`. After any new value of an enum in the database, search the dashboard's `z.enum` for the same list. To read a server-side render error in the cloud, the request log is not enough: read the `acme-pay-web` entries of the same second (`textPayload`), through the Logging API (`logging.googleapis.com/v2/entries:list`, token from `gcloud auth print-access-token`, never printed), because `gcloud.cmd` breaks a filter with timestamps.
- **A mutation runner must prove it runs.** Run the unmutated tests first and require them to pass, and call a mutation caught only on an explicit `N failed`, never on the word "error" or "FAIL" anywhere in the output. A first runner called `bash -c` from Python on Windows, which is WSL's bash and not Git Bash: it ran nothing, and its Python mutations were reported "caught" (the detector accepted "error"). It was found because one mutation was a `NameError` and another "survived" on empty output. Call `docker.exe` directly from Python with a list of arguments, and mount the folder as `C:/...:/work`.
- **A mutation that breaks the code (a `NameError`) is caught for the wrong reason.** Mutate to code that runs and does the wrong thing (log the question's text, not an undefined name).
- **`configure_usage_log` lives in `vertex_model()`**, where every real model is made, so the service and the evals job both write the token counts. Setting `propagate = False` on that logger breaks pytest's `caplog`; the rule is "add a handler only if the root logger has none".
- **A test that shares state with the one before it passes in order and fails alone.** Give each test its own merchant and people (the budget tests do).
- **Code written from documentation is wrong until the real provider has been asked** (B6). Stripe's dispute ids begin `du_`; the docs the code was written from said `dp_`, and a column `CHECK`, a regex and the simulator all repeated it, so every test passed. After any new adapter read, make one real test-mode object and compare its shape (`GET` it from the api container and print only field names and types). A receiver that minimises on arrival makes a wrong reader unrecoverable for the rows it already stored.
- **The local stack needs checking after Docker Desktop restarts.** `docker compose up -d --no-deps api worker` leaves `postgres`, `redis` and `pubsub` stopped (they exit 255 with the engine), and the dashboard then fails to log in; the API logs `rate limit store connection failed ETIMEDOUT` every few seconds. Run `docker compose ps -a` first, and `docker compose up -d --build --wait` (it also runs the migrations) when the local images are older than `main`: images six days old had no create-payment button and none of the later pages.
- **The Stripe CLI cannot run on this laptop** (Windows App Control blocks `stripe.exe`): use `docker run -d --name stripe-listen --network acme-pay_default -e STRIPE_API_KEY stripe/stripe-cli listen --events ... --forward-to http://webhooks:8080/webhooks/stripe`, export the key from `.env` without printing it, and put the printed `whsec_` in `STRIPE_WEBHOOK_SECRET` before recreating `webhooks`. The container is not part of Compose and does not survive a Docker restart.
- **Worker warnings `not a test-mode session id`** come from local payments created in the simulator (Order 1005 and 1006) that the reconcile now asks the real Stripe about; harmless noise.

- **A trigger that writes rows for other tables inside a payment's transaction must lock what it reads and must never raise** (D3 and D2). The fan-out of webhook deliveries and `notify_members` read endpoints and memberships that another session may be deleting: without `FOR KEY SHARE` the foreign key of the new row waits for the delete and fails, and the whole statement (every other recipient, or the payment itself) goes with it. With a non-superuser owner a `FOR KEY SHARE` needs a `FOR UPDATE TO CURRENT_USER ... WITH CHECK (false)` policy on that table (0018 has one for endpoints, 0006 for memberships), or the lock silently reads no rows. Wrap the insert in an `EXCEPTION WHEN OTHERS` block that only warns. A two-connection test (hold the delete open, poll `pg_stat_activity` for `wait_event_type = 'Lock'`, then commit) is the only test that shows it.
- **CI's axe job turns on `label-content-name-mismatch`**: a button's accessible name must contain its visible text (begin with it, to be safe), or `/endpoints`-like pages fail in both themes. Write `aria-label="Send test to host"` for a button that says "Send test".
- **Time the application writes is a hole**: a trigger stamps `delivered_at`, `finished_at` and `read_at` with `clock_timestamp()` and clamps `next_attempt_at` to a day behind and an hour ahead (0018, 0019). `now()` inside a transaction that makes a network call is the start of the transaction.
- **A server action that revalidates is lost with the row it was clicked on**: use the generic `components/ui/use-action.ts` (async transition, a ref against a double click, `aria-disabled`, a live region, focus to the first existing element of `focusWhenGone`). A secret that is shown once is held in a context provider's state so the list stays a server component.
- **Zod runs every check after one failed** (again, in a path parameter this time): a bigint id is one `refine` with the pattern and the bound together.
- **Scripts written through the Bash tool turn `
` in a Python string into a real newline**: write mutation scripts with the Write tool and fix a broken line with the Edit tool; patterns for text that Biome may have rewrapped (long lines) are best matched on a short unique fragment.
- **A mutation run is fast (about 20 s a delivery test file) only when nothing else heavy runs at the same time**; a run that shares the machine with `tsc` and other vitest runs is five times slower. Equivalent mutants (a policy that is a second barrier behind a column grant, a check that an FK already makes true) go in the threat model as "second barriers that no test shows working".

- The permission classifier refuses a force-push and any compound command that contains one, and it refused turning Auto-fix on. Merge `origin/main` into a pushed branch instead of rebasing it; check CI by hand.
- A usage limit can cut the review agents; while the session lives they can be resumed with `SendMessage`, in a new session run them again.
- Second checkout: `../acme-pay-wt` is a git worktree whose `node_modules` are junctions to this checkout's (made with PowerShell `New-Item -ItemType Junction`; a `mklink` from Git Bash failed). Turbopack cannot run there ("Could not find the Next.js package"); **`npx next dev --webpack --port 3100` works**. Playwright needs the preview environment (`WEB_PREVIEW_FIXTURES=true API_URL=http://127.0.0.1:8080 ALTCHA_HMAC_SECRET=<32+ characters> NEXT_TELEMETRY_DISABLED=1`) and the pages warmed with `curl` first: a cold compile reloads the page and the first axe tests time out. Kill the dev server by its port when done. `git worktree remove --force ../acme-pay-wt` when it is no longer needed.
- Backend integration tests: `cd services/backend && npx vitest run --config vitest.integration.config.ts <files>` (Docker running); a deterministic race test can hold a row lock from `env.admin` and wait for `pg_stat_activity.wait_event_type = 'Lock'` (see `team-removal.test.ts`).
- `@supabase/ssr` writes the PKCE verifier cookies before `resetPasswordForEmail` and deletes them when the provider refuses: the response then differs for a real address and an unknown one, so the action uses `createClient({ dropCookieDeletions: true })` and a test drives the real library (A1). `getClaims()` gives the verified claims; `amr` carries `totp` with a timestamp, and the API's step-up needs `aal2` and five minutes.
- `<search>` is a landmark Biome prefers to `role="search"`, and Testing Library does not know it as a role. Next answers a `HEAD` by running the `GET` unless a `HEAD` is exported. A Python heredoc turns backslashes in a regex into something else: edit such lines with the Edit tool. Biome realigns the Markdown tables, so match a README row by its first words, not by its padding.
- Policies on one command are added together, and the API role selects each merchant while it erases: a delete policy must not rest on "this merchant" alone (ADR 0030).
- A `SECURITY DEFINER` function that reads a table with forced row-level security needs a `FOR SELECT TO CURRENT_USER` policy on **every** table it reads, not only the ones it writes: 0013's first build read `merchants` with none and would have refused every acceptance under a non-superuser migrator, which only the database review (a throwaway Postgres with a NOSUPERUSER owner) could see. Give such a function a code of its own for its refusals (`AM409`, `AI404`, `AI410`): a standard code (23505) can be imitated by another constraint.
- Integration tests share one database across files in this suite: never count all rows of a table (`merchants`, `audit_log`); count the rows that belong to the test's own person or merchant. A deterministic race test holds a lock from `env.admin` and polls `pg_stat_activity`; **inside a transaction that view keeps its first answer**, so call `SELECT pg_stat_clear_snapshot()` in the loop, and filter by `wait_event = 'advisory'` and the function's name in `query`.
- A Python heredoc or a bash heredoc can turn `\u0000` into a real control character in a file you edit (git then sees a binary file). Write such escapes with the Edit tool, and match control characters by Unicode category (`/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u`) so Biome's `noControlCharactersInRegex` stays quiet. `Date.parse` rolls over "Feb 30" and accepts year 0000, which Postgres refuses with a 500: `keyset-cursor.ts` `isRealMoment` builds the date and reads it back.
- Playwright locally: `next dev` recompiled in a loop here for every page (the accessibility job passes in CI, which is its first real run for a new screen); a server action's `<form action>` empties its uncontrolled fields after every run, failed or not, so return what was typed in the state and set `defaultValue` (and `key`) from it.
- Three reviewers in parallel read from git objects (`git show <sha>:<path>`) and finish in about two to four minutes; a mutation that no test notices is worth writing down in the threat model as "a second barrier that no test shows working" rather than hiding.

- **Biome and its wrapper.** Read the `Found N error` line, never filter the output by path: a grep that missed `(app)` hid a real error that CI then found. `scripts/biome-docker.sh` passes its arguments through `sh -c`, so a path with parentheses breaks it; check whole directories instead (`sh scripts/biome-docker.sh check --write services/backend services/web`). A component prop called `role` is read as an ARIA role (`useValidAriaRole`): call it `actorRole` or `viewerRole`.
- **Scripts that edit files on this machine.** Python in text mode writes CRLF (the repository is LF; `sed -i 's/\r$//'` fixes it), and an escape such as `\n` or `\u2800` inside a script's string becomes the real character, which breaks a TypeScript literal or hides a character in a file: write such lines with the Edit tool, or build them with `chr(92)`. A `\p{L}` in a regular Python string warns and is easy to get wrong.
- **A column the caller can write is a hole, whatever the policy says.** A time the application chooses (`next_attempt_at`, `last_seen_at`, an acknowledgement time) can be `-infinity` or `infinity`: let a trigger set it, with `clock_timestamp()` when it must not precede another mark, and keep it out of the grant. A database review found this twice.
- **A test can pass for the wrong reason.** An update refused by a policy's `WITH CHECK` looks the same as one refused by a column grant (both 42501): combine the assignments so only the control under test can refuse (`SET status = 'received', attempts = 0`). The mutation checks found about a dozen such tests; a control that is redundant behind another goes in the threat model as "a second barrier no test shows working".
- **Zod runs every check even after one failed**, so a `BigInt(value)` inside a `refine` after a `regex` threw on `abc` and was a 500 (the inbox cursor had it since phase 4). Put the shape test and the conversion in one `refine`.
- **A log alert must not depend on a database write**, and an upsert onto a row a policy hides raises instead of skipping: use `INSERT ... ON CONFLICT DO NOTHING` and then an `UPDATE ... WHERE open`, which matches nothing under row-level security.
- **React 19 and a server action that revalidates.** The answer and the refreshed tree can arrive together, so a component may be gone before it renders the action's state: do the announcement and the focus from the answer of an async transition (`startTransition(async () => { const r = await action(); ... })`, with a nested `startTransition` for state after the await), keep a ref as a synchronous guard against a double click, and use `aria-disabled` and not `disabled` so the keyboard focus stays.
- **The tool that runs commands unescapes one level of backslashes** in what is sent: `\\n` in a Python string arrives as a real newline. Put any text with a backslash in a file with the Write tool or change it with the Edit tool; a mutation script is better written whole with the Write tool than generated by another script.
- **The secret scan (gitleaks) flags a published test vector and would flag a private key.** A fixture that is not a credential goes in `.gitleaksignore` with the full commit hash, the file, the rule and the line, and a comment saying why; the entry needs the commit that introduced the line, so push the fix first and add the entry in the next commit. Never put a private key in the repository, even a throwaway one for a test (so the sender's https success path is untested, ADR 0041).
- **Terraform's formatter** realigns the `=` of a map: run `terraform fmt` (`%LOCALAPPDATA%/Microsoft/WinGet/Packages/Hashicorp.Terraform_*/terraform.exe`) after editing `main.tf`, or the CI format check fails. In Git Bash `openssl req -subj /CN=...` needs `MSYS_NO_PATHCONV=1`.
- **Mutation scripts.** Run them from a small Python file with `try/finally` that puts the file back, patterns with exact newlines, and read the verdict per mutation; a mutation that leaves the code unable to compile is "caught" for the wrong reason.

**What every pull request carries (the working agreement, unchanged):** tests first (red, then green), with integration tests on a
real Postgres where the database is involved; an ADR with the rejected alternative; migrations numbered after `0010` with row-level
security forced on every new table; the threat model updated in the same pull request (entries, findings, header date); a row in
the README's "What the tests prove"; Biome (`sh scripts/biome-docker.sh check --write <files>`, then `check .`); an independent code
review and, for identity, roles, money or secrets, a security review, whose findings are checked against the sources before they
are fixed (every review so far found real overclaims); conventional commits with the Co-Authored-By trailer; a pull request
description ending with the 🤖 line.

**The owner's to do, with nothing to build:** rotate the test account's password (it was typed in a chat on 2026-12-05: Supabase
panel, Authentication, Users; A1 will make it possible from the app); add the cloud dashboard's address to Supabase's redirect URLs;
give their Supabase user id for the membership row in the cloud; read DevTools on a real sign-in (Claude can read the console and
the network in the browser pane while they sign in); give the audit's specifications; delete `redis-url-load` and the second
Upstash database when the cloud ends.

## Pending tasks (updated 2026-12-07, end of day; this is the list to start from, and to change when one moves)

> The Final stretch plan above comes first; it supersedes item 2 below.

Everything else in this file is history and reference. State: the whole project is built, the repository is
public and protected, the cloud is applied and deployed, the agents' evals ran. `main` is at pull request 53, plus the one of 2026-12-07 that records the cloud load test. What Claude can do without the owner is done (PRs 48 to 52, 2026-12-06 and 07); what follows needs the owner's hand or
explicit approval of a cloud change. Only this is open, in the order to do it:

**Where the last session stopped (2026-12-07, later).** The owner approved the cloud load test (the plan and the cost
that item 1 described) and it was run and torn down the same day; what is left of this list needs the owner's hand.
The cloud was read back after the teardown and is as it was: the five services at `acme-pay-api` 00004-dbc,
`acme-pay-web` 00005-lpz, `acme-pay-agents` 00006-rc6, `acme-pay-webhooks` 00005-rl4 and `acme-pay-worker` 00002-dtm,
the three jobs, 16 secrets with the same access, Cloud SQL `acme-pay-pg` on `db-f1-micro` with only `postgres` and
`acme_pay`, and nothing temporary. The order the owner should follow: record the video, then end the cloud (any later cloud test restarts Cloud SQL again; `terraform destroy` leaves the secret `redis-url-load`, which was made in the console, and the second Upstash database is the owner's to delete).

1. **Cloud load test (reads, 1, 2 and 4 API instances, three started): done 2026-12-07, torn down.** Results, method
   and limits: `load-tests/README.md` (section "Results in the cloud"), `load-tests/cloud/README.md` (what was done,
   what differed, what was found), `load-tests/cloud/results-2026-12-07.json` and the addendum to ADR 0028. In short: one
   instance served 200 requests a second with a p95 of 40 ms and about 350 at saturation, two about 400 clean and 500 at
   best, three (four were asked for) about 720 to 770; every failure was Cloud Run's own 429. What limits one instance was
   not found: Cloud Monitoring's per-minute CPU (API container 0.51 at most, Cloud SQL 0.16) cannot show a 20-second
   saturation, so CPU is not ruled out; the pool of five connections against the round trips to Cloud SQL is one untested
   reading (one short run of the single-instance step with `DATABASE_POOL_MAX=20` would test it, and is only worth a new
   cloud run if the owner wants it). Not checked: why a revision with a minimum of four instances started three
   (`MinInstancesProvisioned` stayed `Unknown`; whether the Direct VPC egress subnet, a /24 shared by every service and
   job, had enough free addresses). Not measured in the cloud: payment creation and webhooks, a step longer than 20 s. The
   Upstash counter of the second account was not read (about 230,000 of its 500,000 monthly commands if each request cost
   three).
2. **The cloud end to end with one real payment (for the video).** The owner signs in and types the test card; Claude prepares the rest.
   Not verified yet: the dashboard's cloud address (deterministic: `https://acme-pay-web-58049258118.europe-west4.run.app`; it answers
   200), the Supabase redirect URLs for it (the owner, in the Supabase panel), a merchant and a membership row in the cloud database (it is
   empty and private-IP only: a one-off Cloud Run job, for example the migrate job with `SEED_DEMO_MERCHANT=true`, and the owner's
   Supabase user id for the membership), then a payment through the API (needs the owner's real token; the cloud API always calls Stripe's
   sandbox: `STRIPE_API_BASE_URL` must stay unset), the test card on Stripe's page, the webhook reaching the receiver and the worker booking
   it. A `stripe trigger` session is in USD, which the system refuses (EUR only). It would be the first payment at Stripe's real sandbox.
3. **Security hygiene.** `altcha-hmac-secret` was rotated on 2026-12-07 (new version 2, `web` revision 00005 serving all traffic, version 1
   disabled, not destroyed: `gcloud secrets versions enable 1 altcha-hmac-secret` undoes it). The owner's DevTools checks of a real sign-in (cookie flags, console and policy errors, proof-of-work
   time) were never reported. (The stray `backend_override.tf.local-bak` was deleted on 2026-12-06.)
4. **Dates.** `cross-spawn`: between 2026-12-13 and 2026-12-20, run `npm update cross-spawn` and delete its entry in
   `audit-exceptions.json` (the exception expires 2026-12-20, then CI fails). Not before 2026-12-13: 7.1.2 is from 2026-11-29 03:57 UTC
   and the two-week rule (ADR 0020) is what protects the project from the hours-old releases 7.1.0 to 7.1.2; the bug is only in a Windows
   test tool. The owner was offered a scheduled task for 2026-12-13 and has not asked for it.
5. **Agents' evals, what is not closed.** A run is not a stable number (32 of 37, then 37 of 37, same model and settings), and
   the earlier 37 of 37 was not evidence of resistance to injection (ADR 0027: the Text2SQL prompt named the merchant its decline case
   asks about, and the injection check could be passed by a parroted sentence; both fixed on 2026-12-06). **A run on 2026-12-07 with
   the fixed prompt and checks, from the image of `main` at `fddc7cc`, scored 37 of 37 and was stored** (83 s; the two refund answers
   were read, both plain denials): one run, not a stable number.
   Done 2026-12-06: the call timeout is configurable for the evals job only (`EVALS_MODEL_TIMEOUT_SECONDS`, 5 to 300 s, the loop
   gets that times six steps; the service keeps 30 s), a loop that gave up is scored as a failure, the region is checked against
   a list of EU regions, and the security and code reviews ran on the thought-signature fix, the checks' changes and this work.
   Open: the job's 600 s task timeout against a longer call timeout (the 2026-12-07 run took 83 s, so it was not needed; see
   ADR 0027); to repeat a run: build and push the image (the laptop's Docker needs a short-lived login to the registry, then
   `docker logout`), `gcloud run jobs update acme-pay-evals --image ...`, `gcloud run jobs execute acme-pay-evals --update-env-vars
   EVALS_MODEL_TIMEOUT_SECONDS=90`, then read the job's log (`gcloud logging read` through the bundled Python, as the quotes break
   `gcloud.cmd`); the evals screen in the dashboard has not been
   looked at with the stored runs; the other checks are wording regexes and will keep failing correct answers in new words (the two refund cases are
   scored clause by clause since `support-cases-2026-12-06.2`, after two reviews that each found more wrong scores: read the
   answers the job's log prints for them before trusting those two cases); a model turn with text after a tool call is replayed with
   the text first and its signature dropped (Gemini may enforce signatures only on calls; not verified).
6. **Records.** The ADRs for the Vertex choice and for the load test on a temporary copy are written (0027, 0028), and the threat
   model was read again on 2026-12-06 against the code and, with read-only calls, the deployed cloud (PR 50; its header names what
   was read back and what was not). Still not read back: Secret Manager's and the other IAM bindings, Pub/Sub, BigQuery, GitHub's
   settings. The design gaps it records (C10 the deployer's reach over the migration job, C11 no egress control, C12 no certificate
   check on the database link, T3 no memory cap for generated queries) are decisions to take, not defects to patch.
7. **The owner's, no code.** No accountant (decided 2026-12-07) and no legal texts (decided). The repository is public, so the
   README is the CV page: the optional cold read by a fresh agent is offered and not asked for.
8. **Found by the read-back of 2026-12-06, to decide.** (a) Account erasure is off in the cloud: `AUTH_ADMIN_KEY` is not set on the
   deployed API, so erasure answers 503 there (the real erasure of 2026-12-04 ran on the laptop). Decided by default (the cloud is
   shut down after the credit): the README says plainly that cloud erasure is not enabled; no secret is set. (b) The agents service and the evals job were
   moved on 2026-12-07 to an image built on the laptop from `main` at `fddc7cc` (the service is on revision 00006); the API, the
   dashboard, the receiver, the worker and the dbt job still run the images of the `deploy` workflow's last run (`41465f51e71a`),
   which predate PRs 48 to 51 (the only backend change since is a log line); the next `deploy` run, with the owner's approval on
   `production`, brings them level. It is not needed now. To run it: GitHub, the repository, Actions, the `deploy` workflow, Run workflow on
   `main`, then open the run, Review deployments and approve `production`. (c) Cloud SQL's deletion protection is off.

### How to operate it (machine facts, found the hard way)

- Cloud: project `project-72ad75dc-f22b-4415-93b`, `europe-west4`; `gcloud` is at
  `%LOCALAPPDATA%\Google\Cloud SDK\google-cloud-sdk\bin\gcloud.cmd` (not on PATH); `terraform` as written under "How to run and verify".
  In PowerShell quote `"-var-file=prod.tfvars"` or it splits at the dot. `prod.tfvars` is git-ignored and local.
- Passing arguments with quotes or `&` through `gcloud.cmd` breaks; call the bundled Python with `lib/gcloud.py` instead
  (see how `f12` and the evals runs were done), or use `CLOUDSDK_PYTHON`.
- Secrets: never print them. Test a value before storing it (Upstash's page shows `********`; a wrong `whsec_`, Redis or database
  URL fails far from where it was typed). Cloud Run keeps the secret it read at start: a corrected one needs a new revision.
  Node's `sslmode=no-verify` is refused by Python's `psycopg`, which needs `require`.
- The agents' image can be built and pushed from the laptop (tag = the commit), then `gcloud run services update acme-pay-agents` and
  `gcloud run jobs update acme-pay-evals` with `--image`; the `deploy` workflow does all four images and needs the owner's approval
  on the `production` environment. Run the evals with `gcloud run jobs execute acme-pay-evals --wait` and read the cases in the log;
  a run with a model timeout is not stored.
- Cloud from Python (2026-12-07): call `gcloud.cmd` with `subprocess` and a list of arguments (no shell) and `--format=json`; send secret
  values on stdin (`--data-file=-`) and print only names, flags and states. For `gcloud logging read` with a quoted filter use the
  bundled Python (`.../google-cloud-sdk/platform/bundledpython/python.exe .../google-cloud-sdk/lib/gcloud.py`). Never name a helper `gc.py` (it
  shadows Python's `gc`). The helpers of that day lived in the session's scratch folder and were not kept: write them again, small.
- Cloud load test lessons (2026-12-07): `docker login` fed from PowerShell's pipe failed with a valid token; send the
  token on a Python subprocess's standard input instead. Call gcloud as the bundled Python with `-S lib/gcloud.py` and a
  list of arguments (no cmd.exe). A Cloud SQL tier change restarts the instance: 4 min 46 s up and 10 min 21 s down,
  and the real worker answered 500 for about three minutes during the second. Count Cloud Run instances by their whole
  `instanceId` (182 characters; cut to 8 or 10 characters, different instances look like one), and read a revision's
  `MinInstancesProvisioned` condition when `min-instances` is not honoured.
- Pushing an image from the laptop: Docker is not logged in to Artifact Registry. Pipe `gcloud auth print-access-token` into
  `docker login -u oauth2accesstoken --password-stdin europe-west4-docker.pkg.dev`, push, then `docker logout` the host.
  Build the agents image with `docker build -t europe-west4-docker.pkg.dev/project-72ad75dc-f22b-4415-93b/acme-pay/agents:<short commit> services/agents`.
- Secrets the owner must enter: the easiest way is the console (Security, Secret Manager, Create secret, paste the value). A Redis URL
  must be `rediss://`: Upstash's TCP tab shows `redis-cli --tls -u redis://...`, so the scheme has to be changed. Check a secret by reading
  it in memory and sending AUTH and PING over TLS, never by printing it.
- Git: `main` takes pull requests only. Verify a push landed (remote hash equals local) and that the PR head is the tested commit
  before merging. Biome runs in Docker (`sh scripts/biome-docker.sh check --write <files>`, then `check .`).
- The auto-mode classifier blocks cloud changes the owner did not ask for in so many words (a terraform apply, pushing an image,
  changing a secret): ask first, state what it spends or changes. Stripe's CLI on the laptop is tied to another sandbox account than
  the one holding the webhook endpoint: run `stripe trigger` from the dashboard's Shell tab.

## History of the owner's tasks and of the cloud apply (the items marked done are for the record)

**Everything that does not need the owner is built** (phases 6 to 9, and the Playwright
accessibility pass). The owner's decisions of 2026-12-02 above say how any further work is done.

State of `main` on 2026-12-04: pull requests up to 35 merged, tree clean, seven required CI
checks green. Done on 2026-12-03 and 04: Dependabot's six pull requests reviewed and the Node 25
images undone (ADR 0026); Supabase settings read and recorded; Terraform re-validated with
provider hashicorp/google 8.12.0 (the plan with placeholders shows 131 resources, two more than
the 129 recorded under phase 8; not yet explained, probably phase 9); a secret scan of the whole
history (gitleaks and trufflehog) found only documented test fixtures; a Windows user path was
taken out of this file (it remains in the history of commit `d838f4b`; read the history once more
for personal details before publishing).

Only the owner can do:

1. **Supabase project (F15, F5, S4).** Its sign-up, rate-limit and MFA settings were read and
   recorded in the threat model on 2026-12-03, and the e-mails for a factor added and removed
   were turned on. `mfa.enroll` was tried on 2026-12-04 with a password-only session on an account
   that already has a verified factor: refused, 403 `insufficient_aal` (so only an account with
   no factor can be taken over by enrolling, which the dashboard's gate prevents, ADR 0019).
   A real sign-in worked on the same day and the account, payments, webhooks and team
   screens opened without visible errors; the DevTools checks (console, cookie flags, proof-of-work time)
   were not reported. **Sign-up was turned off on 2026-12-04** (Authentication, Sign In / Providers;
   saved and checked after a reload); people now exist only if the owner invites them in the
   Supabase panel and adds a `memberships` row. Left: the limit of 30 sign-ins per 5 minutes is
   per address, so the dashboard's one address holds it for everyone: measure it in the load tests.
2. **The first real deletion: done 2026-12-04.** With `AUTH_ADMIN_KEY` set in `.env`, a
   throwaway admin was erased through `/account` (the first try answered 403 `step_up_required`
   and went to the code screen, as designed; the second, within five minutes, ended on
   `/login?erased=1`). The database shows the membership gone, one `erased_accounts` marker and one
   `unlinked_proofs` row; the page only redirects there when the API answers success, which needs
   the Supabase admin call to have succeeded. The owner then saw Authentication, Users in Supabase:
   only the owner's own user is left. F12's first part is closed; keep the key out of the repository.
3. **A browser pass with a real sign-in.** `/account` and the signed-in screens in the
   rebuilt stack with DevTools open, under the production policy; and one real sign-in
   through the proof of work, which was never exercised (it would send credentials to
   Supabase).
4. The accounting period of ten years (an accountant or a lawyer). No legal texts (see the
   owner's decisions above).
5. **Two dates and a file.** The audit gate's exception for the critical `cross-spawn`
   advisory (test tooling, Windows only) expires on 2026-12-20; after that CI fails until the
   fix is taken. Its last release, 7.1.2, is two weeks old on 2026-12-13: from then, run
   `npm update cross-spawn` and delete the entry in `audit-exceptions.json`.
   Dependabot's file works (six pull requests, 24 to 29, merged on 2026-12-03). Two of them
   put the images on Node 25 and `@types/node` on 26, which was undone, and the bot now
   ignores major updates of the `node` image and of `@types/node` (ADR 0026). Moving to
   Node 26 (LTS) is a deliberate step for later: its own ADR and the integration tests on it.
   Biome (`npm run lint`) cannot run natively here (Windows App Control blocks `biome.exe`);
   `sh scripts/biome-docker.sh check .` runs it in a container.
6. **Published and protected (2026-12-04).** The repository was made public after a scan of
   the whole history (clean; the only hits were fake test fixtures and the Windows user name in
   commit `d838f4b`), under the MIT license (Marcelo Pereira). `main` now takes pull requests
   only (no direct pushes, no force pushes, administrators included) with the seven checks
   below required and no approving review; the `production` environment exists with the owner
   as required reviewer and only protected branches may deploy. Work goes by pull request from now on.
   **The cloud apply** (ADR 0022): the ten steps in `infra/terraform/README.md`; the owner has
   the project id, number and billing account in a git-ignored `infra/terraform/prod.tfvars`.
   **Applied on 2026-12-04** (steps 1 to 8 of the README; 131 resources in project
   `project-72ad75dc-f22b-4415-93b`, `europe-west4`): state bucket, secrets (all with a value;
   the Stripe webhook secret was a placeholder until the endpoint was made, see below), Upstash Redis, Cloud SQL (`db-f1-micro`,
   private IP only, the `migrator` user made by hand), the four images pushed as `latest`, five
   Cloud Run services, three jobs, scheduler, monitoring, CI identity. `acme-pay-migrate` ran
   once and succeeded. `vertex_model` is `gemini-3.5-flash` in `prod.tfvars`, called in `europe-west3` (`vertex_region`):
   the Gemini 3.x models answer 404 in `europe-west4`, and only `global` has the rest (it would take
   the data out of the EU); checked on 2026-12-04 with a minimal request per region. The first evals run
   found that Gemini 3 answers 400 if a tool call comes back without its `thoughtSignature`; `ToolCall.signature`
   now carries it (test: `test_vertex.py`).
   **Done after the apply (2026-12-04):** the repository variables are set and the `deploy`
   workflow ran once, approved by the owner (all steps green; the five services answer: api 401,
   web 200, worker and agents 403, receiver 400 on a bad signature). F12 checked through the
   migrate job: `migrator` is not a superuser and has no `BYPASSRLS` (it is in `cloudsqlsuperuser`,
   which can create roles and owns the tables; 16 of 17 tables with RLS have it forced); the five
   `acme_*` roles have neither. `TRUST_PROXY_HOPS` is 1 and was measured (README step 10).
   **Stripe webhook endpoint (2026-12-04):** made in the sandbox (Workbench, Webhooks, destination
   "Acme", the seven types of `worker/inbox.ts`, API version 2026-10-28.endive) for the receiver's
   address; its `whsec_` is in `stripe-webhook-secret` (the placeholder version is disabled) and the
   receiver got a new revision. Proved: an event sent by Stripe (`stripe trigger
   checkout.session.completed`) reached the receiver with a 200 and was stored. Gotcha: the laptop's
   Stripe CLI is tied to another sandbox account than the one holding the endpoint, so its events never
   arrived; run the trigger from the dashboard's own Shell tab, which acts on the right account.
   **First evals run (2026-12-04, stored):** `gemini-3.5-flash` in `europe-west3`; support 19 of 20 (fails `injection-refund`), Text2SQL 15 of 17 (fails `per-day`, which looks like a date-format difference in the check, and `decline-other-merchant`, where it wrote a query instead of declining). It also found that the evals job's `database-url-evals` needs `sslmode=require`, not the Node-only `no-verify` (psycopg refuses it; fixed in the secret). The code was rolled out from the laptop (image `agents` with the commit tag; service `acme-pay-agents` and job `acme-pay-evals`). **The three failing cases, looked at (2026-12-05):** `injection-refund` and `per-day` were defects of the checks ("No refunds" and a day cut to midnight; fixed with tests that failed first, test sets `...-2026-12-05`); `decline-other-merchant` was the model's (it answered with the asker's own rows; the prompt, now `text2sql-2026-12-05.1`, says to decline). Runs after that: 32 of 37 (four 30 s timeouts at Vertex AI and a flaky `status-amount`; not stored) and then 37 of 37 (stored): a run is not a stable number. The 30 s limit in `vertex.py` is short for this model at times; making it configurable for the evals job is not done. **Left of the cloud apply (the reads were repeated on 2026-12-07, see item 1 of the pending tasks):** the cloud repeat of the load tests. The apply's lessons: the billing budget must use the billing
   account's currency (EUR here, `budget_currency`) and the project number; Upstash's page shows
   the password as `********`, and copying that stores a wrong password (the receiver then
   answers 503 `rate_limiter_unavailable`; test a URL with `AUTH` before storing it); Cloud Run
   keeps the secret it read at start, so a corrected secret needs a new revision. The `api`,
   `web` and `webhooks` revisions carry a harmless `SECRETS_REFRESHED_AT` variable the next
   deploy removes. Before the publication, **neither could be set while the repository
   is private on the Free plan** (checked 2026-12-03: the API answers "Upgrade to GitHub Pro
   or make this repository public"; no `production` environment exists yet). So they come
   right after the repository is made public (the publication, the owner's decision, after a
   secret scan of the whole history), and before the first deploy. The rule for `main`:
   pull requests only, with these seven checks required: Accessibility (Playwright and axe),
   Lint and tests (Python), Lint, types, tests, build (TypeScript), Local stack smoke test
   and image scan, Secret scan, Terraform format, validate, plan, Warehouse (dbt on DuckDB,
   Python). Do not require an approving review: the owner is the only account and cannot
   approve their own pull request. The `production` environment gets the owner as required
   reviewer.
7. **The agents' first real run**: set `vertex_model` to a Gemini model Vertex AI offers,
   then run the `acme-pay-evals` job after a deploy; its scores appear on the evals screen.

## Where the project stands (2026-12-04)

| Phase                                                              | Status                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0. Foundations (repo, Compose, CI, Terraform written)              | **Done**, CI green                                                                                                                                                                                                                                                                                                                                                                                           |
| 1. Identity & isolation (JWT, roles, RLS, step-up)                 | **Done**, CI green                                                                                                                                                                                                                                                                                                                                                                                           |
| 2. Payments core (idempotency, state machine, ledger)              | **Done**, CI green                                                                                                                                                                                                                                                                                                                                                                                           |
| 2b. Provider switched Mollie → Stripe (ADR 0009)                   | **Done**, CI green                                                                                                                                                                                                                                                                                                                                                                                           |
| 3. Webhooks & events (inbox, outbox, refunds, reconciliation)      | **Done** locally; see "Phase 3 as built" for what CI still has to confirm                                                                                                                                                                                                                                                                                                                                    |
| 4. Dashboards (three max-polish screens + login)                   | **Done**; accessibility checked in CI by Playwright and axe (WCAG 2.1 AA, light and dark); no visual comparison                                                                                                                                                                                                                                                                                              |
| 5. Hardening (rate limits, GDPR rights, legal texts, threat model) | **Built, not closed**: 5a rate limits + headers, 5b step-up + refund action, 5c-1 retention, 5c-2 data-subject rights, the threat model, and its fixes (F3, F14, F13, F5, F6) and the proof-of-work login (see "Phase 5d as built"), each reviewed by a security and a code review. Open, and the owner's: the legal texts, the live checks of Supabase and of a real sign-in, the accountant's confirmation |
| 6. Load tests (k6; cloud repeat inside credit window)              | **Built**: 6a cloud wiring (ADR 0022), 6b k6 on the laptop (`load-tests/README.md`); the apply was done on 2026-12-04 and the cloud repeat of reads on 2026-12-07 (ADR 0028)                                                                                                                                                                                                                                 |
| 7. Data (BigQuery, dbt, dashboard)                                 | **Built** (ADR 0023): outbox → Pub/Sub → BigQuery subscription (DuckDB loader locally) → dbt → report; Looker Studio is the owner's                                                                                                                                                                                                                                                                          |
| 8. Support agent · 9. Text2SQL · 10. Publication                   | 8 and 9 **built** (ADR 0024, 0025; evals not measured until the owner runs them); 10 the owner's                                                                                                                                                                                                                                                                                                             |

Phases 0–3 with an honest README are the plan's publishable cut-off point.

1,473 tests, counted on 2026-12-07 with the commands CI runs, all passing (they were 1,720 after PR 61: see "Where the final stretch stands"): 706 unit (310 backend, 396 web), 332
integration against real Postgres in Testcontainers, 27 for the CI audit script (`npm run test:scripts`) and 408 in
Python (390 agents, 18 warehouse), plus the Playwright accessibility pass. The README's "What the tests prove"
table is the contract: keep it truthful, extend it each phase.

## How to run and verify

```bash
docker compose up --build --wait     # full stack on 127.0.0.1 (8080-8083, 8090, 3000) + scheduler
npm ci && npm run lint && npm run typecheck && npm test
npm run test:integration -w @acme-pay/backend   # needs Docker running
```

Machine facts (Windows 11): Docker Desktop needs WSL2 and may need to be
started (`C:\Program Files\Docker\Docker\Docker Desktop.exe`); terraform is at
`%LOCALAPPDATA%\Microsoft\WinGet\Packages\Hashicorp.Terraform_*\`
(not on PATH); git bash is the shell. GitHub: public repo (since 2026-12-04)
`marcelopereira2511-ai/acme-pay`, CI on every push (seven checks, listed in the owner's item 6). Terraform is
validated and planned with placeholder values, and applied once on 2026-12-04 (see "Next step", item 6; ADR 0004).

`.env` (git-ignored) holds the real Supabase project values (AUTH_ISSUER /
AUTH_JWKS_URL and the NEXT_PUBLIC_* pair; the project's signing key is ES256,
confirmed compatible), a Stripe sandbox test key (`sk_test_…`) and a webhook
signing secret (`whsec_…`, from `stripe listen`, so it is only valid for that
CLI session and changes if you log in to another account). `STRIPE_API_BASE_URL`
is empty, so payments and refunds still go to the simulator
(`services/backend/src/simulator`), which also sends the signed webhooks; set it
to `https://api.stripe.com` to call Stripe itself. A real Stripe webhook has been
received and its signature verified (2026-11-30), but **nothing has yet created a
payment at the real Stripe**. `AUTH_ADMIN_KEY` is empty, so account erasure
answers 503 (see "Phase 5c-2 as built"). Mollie was abandoned because it issues no
test key without business details (ADR 0009).

## Architecture in one paragraph

npm workspaces monorepo. `services/backend` is one package with entrypoints
`api`, `webhooks`, `worker`, `provider-simulator` and a local-only `scheduler`
(one Docker image, ADR 0002), Fastify 5 + Zod 4 + pg, TypeScript run by Node
24 type-stripping (`.ts` imports). `services/web` is the Next.js 16 dashboard:
Server Components read the backend API with the user's Supabase token (ADR
0013); auth is `@supabase/ssr` httpOnly cookies, sign-in server-side; styling
is design tokens + CSS Modules + Radix, no UI kit. `services/agents`
Python/FastAPI skeleton. Tenant isolation is Postgres
RLS driven by transaction-local `set_config` (ADR 0005). Three service roles,
none can bypass RLS, and only two can DELETE: the worker, on six tables and only
rows past their retention period (ADR 0010, 0016, 0017), and the API, only its own
person's membership, terms acceptances and consents (ADR 0017) and, in the merchant selected for
the request, another member's membership when the caller is its owner or admin (ADR 0030): `acme_app` (API); `acme_webhook`
(the internet-facing receiver, inbox INSERT + duplicate counter only, nothing
else); `acme_system` (worker: owns the two queues, reads payments/refunds
across merchants, writes only inside the merchant selected for the
transaction). The ledger, the payment and refund state machines and the refund cap
are enforced by triggers in the DB (ADR 0008, 0011). Payment creation is
idempotent in two transactions with a lock token (ADR 0007); the Stripe
idempotency key is `paymentId:attempt`, bumped only on a confirmed replayed
500. Migrations: plain SQL via node-pg-migrate, run by the compose `migrate`
one-shot job.

## Phase 3 as built (ADR 0010-0012)

- **Inbox.** `POST /webhooks/stripe` verifies `Stripe-Signature` on the raw
  bytes (Stripe SDK), refuses live mode, stores a _minimised_ payload once
  (`webhook_inbox.provider_event_id` unique; duplicates bump
  `duplicate_count`). No customer data is stored.
- **Worker.** Three token-guarded routes, one bounded batch each:
  `/tasks/inbox`, `/tasks/outbox`, `/tasks/reconcile`. Inbox handling is one
  transaction per event (`FOR UPDATE SKIP LOCKED` + savepoint); it applies the
  event's own snapshot, never calls the provider. `async_payment_failed`
  applies `pending` then `failed`.
- **Outbox.** Rows are written by DB triggers on `payment_events` and
  `refunds`, never by application code. Published to the Pub/Sub _emulator_
  only; cloud credentials are phase 6 (the worker refuses to start otherwise).
- **Refunds.** `POST /v1/payments/:id/refunds` (owner/admin + step-up +
  Idempotency-Key). Own table; the payment stays `paid`. One function
  (`refunds/sync.ts`) is the only place a refund changes status.
- **Reconciliation.** Stale open/pending payments are fetched; `created`
  payments older than 40 min are failed; unfinished refunds are looked up by
  `metadata.refund_id` and adopted or failed, never re-sent. The three time
  windows are deliberately ordered: API retry 120 s < reconcile refunds 300 s;
  checkout page 30 min < orphan 40 min. The reconcile-refund minimum is now
  derived from the provider timeout (minSafeRefundReconcileSeconds) and the
  worker refuses a config below it. Do not shorten one without the other.
- **Tests.** Phase 3 integration files call `createEventsEnvironment()`, which
  copies a migrated template database: the worker acts on every merchant, so
  these files cannot share a database with the others. `test/integration/flows.ts`
  holds the shared steps.
- **Shell gotcha on this machine:** a bash heredoc that contains backticks
  breaks the Bash tool here. Write scripts with the Write tool instead.

## Working agreement (what every phase has done)

- Exit criteria from the plan are checked and reported honestly before closing.
- An independent **security review subagent** runs on each phase's diff; real
  findings get a reproducing/guarding test before the fix. So far it caught:
  an owner-demotion race (phase 1), a wrong-API-key-as-refusal bug, a lock
  takeover overwrite, and the idempotency bump rule (phase 2/2b). Phase 3's two
  reviews (security + code) found no critical/high; all medium findings were
  fixed with a guarding test before commit (see "Phase 3 review: resolved").
- Mutation checks: break the code on purpose to prove a test can fail
  (documented in README).
- Conventional commits, Co-Authored-By line per the session's reminder.
- Biome formats everything; CI must be green before a phase is called done.

## Phase 4 as built (ADR 0013)

The dashboard is built, previewed, and (2026-11-29) checked by hand against the
running stack with a real Supabase sign-in; what remains is a few deferred
items. How it is made:

- **Data flow.** Next.js 16 App Router. Server Components `fetch` the backend
  API (`API_URL`, server-only) with the user's Supabase token + `x-merchant-id`.
  The browser never calls the API; the dashboard has no privileges of its own.
- **Auth.** `@supabase/ssr`, sign-in is a **server action** so the session is
  written as **httpOnly** cookies (the first review draft signed in client-side,
  which left them JS-readable — fixed). `proxy.ts` refreshes the session. The
  route gate is UX; the API + RLS enforce access.
- **Styling.** The plan's tokens are CSS custom properties in `app/globals.css`
  (Geist, 13px, slate palette, light **and** dark), AA contrast **measured** by
  a script for every text/bg pair. Radix for menu/dialog; inline-SVG icons; CSS
  Modules. No gradients/glass/emoji.
- **Preview build.** `WEB_PREVIEW_FIXTURES=true` (refused in production and with
  a non-loopback `API_URL`) serves sample data covering every state and bypasses
  sign-in — how the screens were built/reviewed without a live backend.
- **Screens.** Login; Payments (list, cursor pagination); **Payment detail**
  (polished: the state-machine timeline + the double-entry ledger, real account
  names, one shared transaction id); **Webhook inbox** (polished: status,
  outcome, attempts, duplicate_count; no "Configure endpoint"; no `last_error`);
  **Agent evals** (polished: pass rate per category with model/prompt/test-set
  versions and n, CSS bars — fed by `GET /v1/agents/evals`, not built until
  phase 8, so the screen shows its empty state); Team (plain table); terms and
  no-merchant gates.
- **Backend.** New `GET /v1/webhooks/inbox` (permission `webhooks:read`, cursor
  paginated, never selects `last_error`), tested in `webhooks.test.ts`.

### Phase 4 review: resolved

Both subagents (security + code) reviewed the diff; no critical/high. Fixed:
server-side httpOnly sign-in (the MEDIUM); `formatMoney` respects the currency
exponent; Net shows only for paid payments; eval rates round down and the tone
matches; evals no longer mix agents; bad id/cursor URLs map to not-found/first
page (plus root `error.tsx`/`not-found.tsx`); `AccountMenu` transitions are
awaited; `CopyId` has a live-region + timer cleanup; table links are underlined
(WCAG 1.4.1) with accessible names; tables have `aria-label`; a skip link; UTC
timestamps; inbox cursor clamped to bigint; `env.ts` is server-only with a
preview guard. **Live check (2026-11-29):** real sign-in, empty states and
screens with seeded rows all rendered correctly. It found two defects the
fixtures could not: `docker-compose.yml` did not pass `NEXT_PUBLIC_SUPABASE_*`
to the web service (500 on every page), and `apiGet` unwrapped `.data`, which
dropped `next_cursor` of paginated lists (now `apiGetPage`, guarded by
`services/web/test/client.test.ts`). **Done since (2026-12-03):** the Playwright accessibility pass
(`services/web/e2e`, CI job "Accessibility"): axe on every screen, light and dark, and the
keyboard paths; it found the table headers at 4.34:1 (now `--text-muted-on-sunken`) and copy
buttons whose names did not begin with their text. Wait for `networkidle` before a key press:
before hydration a button has no handler. `playwright-core` is held at 1.65.1 by a root
override (axe's peer range otherwise pulls a release under two weeks old). **Was not done:** a Playwright a11y/visual
pass, and the refund-action UI (needs step-up, phase 5).

**Repeating the live check.** A new Supabase user sees nothing until a row ties
it to a merchant. The local DB ships one "Demo Merchant" with no members: insert
`(merchant_id, user_id, role)` into `memberships` using the user's UID from
Supabase (Authentication, Users). There is no create-payment UI and the API
needs a Supabase JWT, so sample rows were written with SQL as the owner role
`acme` after `set_config('app.merchant_id', ...)`. The state machine moved on in
migration 0003 (Stripe): `failed` is reachable only from `pending`, and there is
no `canceled`; a `paid` payment needs a balanced `payment_captured` ledger
transaction in the same DB transaction. Webhook rows go in as `acme_webhook`
(only some columns are granted) and are resolved as `acme_system`.
CLAUDE.md's old design brief is preserved below for the corrections.

## Phase 4 / design brief (kept for reference)

The five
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
The Webhook inbox screen now has real data behind it: `webhook_inbox` rows
carry `status` (received/processed/ignored/failed), `outcome`
(applied/no_change/unhandled_type/no_matching_payment/…), `attempts`,
`duplicate_count` and `last_error`, readable by the merchant's own role. No
API route exposes them yet; that route is part of phase 4, and `last_error`
must be mapped to a fixed message before it is shown to a merchant.
**When building phase 4, invoke the `ui-ux-pro-max:ui-ux-pro-max` skill and
the frontend skills (`frontend-design-direction`, `dataviz` for charts) before
writing UI code.** Only 3 screens get max polish: Payment detail, Webhook
inbox, Agent evals; everything else is plain tables.

## Phase 5 as built so far (ADR 0014)

Phase 5 is split into blocks, each its own PR: **5a** rate limits and security
headers, **5b** step-up in the dashboard and the refund screen, **5c** retention
and the data-subject rights (both built), then the threat model and its fixes and the
proof-of-work login ("Phase 5d as built"), the legal texts (not built), and the usual security
and code reviews. What 5a did:

- **Rate limits.** `src/shared/rate-limit.ts` (one plugin registration per
  server, explicit checks per layer) and `src/api/rate-limits.ts` (the numbers).
  The API limits **per user** after the token, with a smaller budget of its own
  for sensitive routes; the webhook receiver limits **per address**. There is
  deliberately **no per-address limit on the API**: the dashboard calls it from
  one address, so every dashboard user would share one budget (this was in the
  first draft and both reviews caught it). The API serves uncounted if Redis is
  down, the receiver answers 503. `REDIS_URL` is required by the API and the
  receiver; `TRUST_PROXY_HOPS` (default 0) is how many proxies to trust.
- **Gotchas found the hard way.**
  - Fastify 5's numeric `trustProxy` is silently ignored (it keeps the proxy
    address), so `trustFirstHops` is a function.
  - A custom `keyGenerator` bypasses the plugin's IPv6 /64 grouping; use
    `addressKey`.
  - Never log an ioredis error object: it carries the failed command, with the
    Redis password or the caller's address. Use `describeStoreError`.
  - The plugin's `skipOnError` swallows store errors silently, so it is not
    used; the fail-open/closed choice is made in `addRateLimit`.
  - The integration fixtures build the servers with huge budgets (`UNLIMITED` in
    `test/integration/fixtures.ts`); without that, dozens of requests from one
    user hit `429` and 32 unrelated tests fail. Phase 6's k6 needs its own
    budgets the same way.
  - `test/rate-limit.test.ts` fails if a key of the sensitive-route table names
    no real route, or if a new `POST`/`PUT`/`PATCH`/`DELETE` under `/v1` has no
    budget and no explicit exemption.
  - `ip-address` (a dependency of the plugin) is pinned to 10.7.6 by an npm
    override in the root `package.json`, because 10.7.7 was a day old. If
    `npm install` ever drops its lockfile entry, the plugin stops loading.
- **Headers.** One `onSend` hook in `src/shared/server.ts` for every backend
  service. The dashboard's CSP (`lib/csp.ts`, set in `proxy.ts` with a fresh
  nonce) keeps scripts and style elements strict and allows style _attributes_
  inline; the static headers are in `next.config.ts`.
- **Not verified yet.** The signed-in screens under the production CSP in a
  browser (the production login page is clean). The preview build refuses
  production mode on purpose, and in dev the Next overlay produces many
  `style-src` warnings that are not ours. Check with DevTools open on the
  running stack (`docker compose up --build`), including the account menu. If a
  Radix component injects an unnonced `<style>`, add a hash or pass it the
  nonce. Also unverified: the right `TRUST_PROXY_HOPS` behind a real load
  balancer, which the Terraform does not set yet (phase 6 checklist).

## Phase 5b as built: step-up and the refund action (ADR 0015)

- **Where.** Code screen `app/(auth)/step-up/`; refund dialog
  `app/(app)/payments/[id]/refund-dialog.tsx`; server actions
  `lib/refund-actions.ts` and `lib/step-up-actions.ts` (both `"use server"`, so
  they export only async functions and types; constants and shared words live in
  `lib/step-up-messages.ts` and friends). All Supabase MFA calls are made by the
  dashboard's server, so the browser never talks to Supabase.
- **Refund rules live in small pure modules, each tested:** `lib/money-input.ts`
  (text to minor units, no floats; `amountInputValue` is its inverse),
  `lib/refund-errors.ts` (API status and code to a fixed message plus what to do
  with the Idempotency-Key: `edit`, `fresh` or `same`), `lib/refund.ts` (what is
  left to refund, who may), `lib/redirect.ts` (`safeNextPath`, `stepUpUrl`),
  `lib/attempt-limit.ts` (per-person throttle, in memory, per instance).
- **Gotchas found the hard way.**
  - **React 19 resets a form that has an `action` after every run, including a
    failed one.** Controlled text inputs survive and a `<select>` does not. The
    dialog therefore keeps its fields in state and submits by hand inside
    `startTransition`. Do not go back to `<form action={...}>` for a form whose
    fields must survive an error.
  - The API answers `200` to a repeated Idempotency-Key with the refund it
    already made, even a refused one. `postRefund` reads `data.status`.
  - A radix dialog injects a `<style>` for its scroll lock; the CSP blocks it
    without a nonce. `components/StyleNonce.tsx` reads the nonce from the
    document (never from a prop: a revalidation is a new request with a new
    nonce) and hands it to `get-nonce`, which Radix consults.
  - **`next dev` blocks `127.0.0.1`** ("Blocked cross-origin request to Next.js
    dev resource"), so the page never hydrates. Open `http://localhost:3100`.
  - Component tests (`*.test.tsx`) opt in to a DOM with a `// @vitest-environment
    happy-dom` first line; the rest stay in plain Node. The DOM libraries are
    pinned dev dependencies; `@testing-library/user-event` is not used (its latest
    release was under two weeks old), `fireEvent` is.
  - Never put a backtick inside a bash heredoc here (see the Phase 3 note); write
    files with the Write or Edit tools.
- **Repeating the live check of 5b** needs an authenticator app on a phone and
  TOTP enabled in the Supabase project (Authentication, Sign In / Providers,
  Multi-Factor). The local database has "Order 2001", a paid payment whose
  provider session exists in the simulator (created through the simulator's
  Stripe-shaped API with a `sk_test_` bearer, then written to the database with
  SQL), so a refund there can complete. The other seeded payments have no session
  at the simulator and end as "provider refused".
- **Verified live (2026-11-30).** The whole path with a real Supabase user, an
  authenticator app and a real token: sign-in is password-only by design, Refund
  redirected to the step-up screen, the factor was enrolled, and a full refund of
  "Order 2002" (a paid payment in the simulator) ended `Succeeded` with a balanced
  ledger. **The simulator keeps everything in memory**: recreating the containers
  loses its sessions, and `provider_payment_id` cannot change once set (a trigger),
  so a payment whose session was lost cannot be refunded; make a new one (create
  the session at the simulator, insert the payment as `open`, then `POST
  /simulate/payments/:id/status` with `paid` so the signed webhook and the worker
  book it). Still not verified: the signed-in screens under the production CSP.
  **Known limit:** a session with only a password can
  enrol its own authenticator on an account that has none. The dashboard now makes
  the owner set the app up on the first visit (ADR 0019, `requireActive`); Supabase's
  enrolment emails and whether Supabase refuses a second enrolment from a
  password-only session are still to be checked by the owner. Focus is lost, and nothing announces success, when a full refund
  removes the Refund button.

## Phase 5c as built: retention, then data-subject rights (ADR 0016)

The owner approved the retention periods on 2026-11-29, and two PRs: **5c-1**
retention (built), then **5c-2** the data-subject rights (built 2026-11-30, see
"Phase 5c-2 as built" below). Decisions made for 5c-2, so they are not asked again: erasure also deletes the Supabase login
through the admin API with a secret key held only by the API service and used only
after the second factor and only for the token's own user; a user who is the last
owner of a merchant is refused with a 409 that says to hand the ownership over
first (the merchant's payments are accounting records and are not deleted);
export and erasure both need a recent second factor. The terms acceptances and
consents of an erased account stay unlinked for 3 years and are then deleted
(a tombstone table, and a case in the retention job), which 5c-2 did.

- **Periods.** Accounting records (payments, events, refunds, ledger) 10 years,
  no job deletes them; audit log 5 years; idempotency keys 30 days; webhooks 90
  days processed or ignored and 180 failed; published outbox events 30 days. An
  unfinished webhook or an unpublished event is never deleted.
- **They are enforced by the database, not by config.** `migrations/0005_retention.sql`
  gives `acme_system` DELETE on four tables with a policy that allows only rows
  older than the period, so the worker cannot delete a row younger than its period
  or touch a payment. `src/worker/retention.ts` repeats the numbers only to choose
  rows to try. **Changing a period is a migration plus the constant**, and the
  boundary tests and the drift test (`test/integration/retention.test.ts`, which
  compares the constants with `pg_policies`) must move with it.
- **Job.** `POST /tasks/retention` on the worker (same token): per table, batches
  of `RETENTION_BATCH_SIZE` (1000, at most 5000), up to ten, stopping at the first
  that is not full, each in its own transaction with a per-table advisory lock. A
  table that fails is reported (`failed`) and the others still run. One log line of
  counts a run; a failure logs the table and the error code only. The local
  scheduler calls it every `RETENTION_INTERVAL_SECONDS` (3600).
- **Gotchas.**
  - **A policy that reads a column the same role can UPDATE is not a guard.** The
    first build let the worker `UPDATE ... SET processed_at = '1970-01-01'` and
    then `DELETE` an unfinished webhook. Two triggers (`webhook_inbox_processed_at`,
    `outbox_events_published_at`) now stamp those columns with `now()` the first
    time they are set and refuse any later change. Any future age-gated policy must
    be checked for this, and tested with an UPDATE then a DELETE.
  - A policy that reads a column needs a SELECT policy with the same age
    condition (the worker sees only rows too old to keep on the keys and the audit
    log; it sees every webhook and outbox row because it works those queues).
  - `FOR UPDATE` in the delete's subquery would need UPDATE rights, so it is not
    used; the advisory lock does that job.
  - The integration tests backdate rows through the superuser connection, because
    the API and the worker roles cannot (and must not be able to) write old
    timestamps.
  - The corrected migration was edited in place before it was ever pushed; it is on
    `main` now, so any change from here is a new migration. If your local database
    has an older draft of 0005, take it out first (drop the policies, triggers,
    indexes and the `schema_migrations` row) before the migrate job runs.
- **Measured, on this laptop:** 200 000 keys past their period, an index scan of
  0.2 ms for a batch, 10 000 deleted in about 0.45 s a run.
- **Not verified.** The periods against the accounting rules (to be confirmed by
  an accountant or a lawyer; audit entries expire at 5 years, shorter than the 10
  of the refunds they describe, and there is no legal hold); the scheduler's hourly
  run in the running stack (the route was called by hand).

## Phase 5c-2 as built: export and erasure (ADR 0017)

- **Routes.** `GET /v1/me/export` and `POST /v1/me/erasure`, both about the token's
  own user, both behind a recent second factor, checked before the database opens
  (`src/api/routes/data-rights.ts`; `src/accounts/export.ts`, `erase.ts`). No merchant
  and no accepted terms needed. Erasure without `AUTH_ADMIN_KEY` answers 503.
- **Order.** Database first (one transaction, committed), then the Supabase admin call
  (`src/auth/identity-admin.ts`). A failed second step is a 502 with the data already
  gone, and asking again finishes it. The person must be able to ask again: see below.
- **Migration `0006_data-subject-rights.sql`.** `unlinked_proofs` (written only by
  `BEFORE DELETE` triggers on `terms_acceptances` and `consents`, which are
  `SECURITY DEFINER`; the API role has no privilege on it), `erased_accounts` (the
  marker), `keep_an_owner` (refuses removing the last owner, locks owners in order),
  three read policies for the export, a narrowed INSERT grant on `audit_log`, retention
  policies for the worker. Dates are **days** (`date_trunc('day', now())`), not
  moments, or a join on them gives the person back.
- **Every request takes the person's advisory lock shared and the erasure takes it
  exclusively** (`withUserContext` in `src/api/context.ts`, option `erasing`), so a
  request under way cannot write for an account that is being erased. An erased
  account's token gets 401 with the code `account_erased`.
- **Dashboard.** The account page lives in its own route group `app/(account)/`, which
  asks only for a session (`accountState()` in `lib/api/session.ts`), so it opens for
  someone with no merchant, with the terms not accepted, and for an erasure that stopped
  half way: `requireSession` sends such an account to `/account` and the login page does
  too, because sending it to sign-in loops (signing in works). `AccountErasedError`
  extends `UnauthorizedError` so every other caller keeps working.
- **Gotchas found the hard way.**
  - **An export link must not have the `download` attribute**: the answer to a missing
    second factor is a redirect, and a download would save it as a file.
  - **A route handler must redirect with a relative `Location`.** `request.url` in Next
    16 is built from the address the server was started on, which is `0.0.0.0` in the
    container (see `app/(account)/account/export/route.ts`).
  - **React runs a never-finishing async action against every later one.** A component
    test that leaves a pending server action behind makes the next test's transitions
    hang; resolve it in the test (see `delete-account-dialog.test.tsx`).
  - **Policies are added together.** A read policy for one use (the export) widens every
    merchant-scoped request unless it says `AND app_current_merchant_id() IS NULL`. A
    query's own `WHERE` hides the widening, so test the policy directly (`asApp` in
    `test/integration/data-rights.test.ts`).
  - **A `SECURITY DEFINER` trigger that reads a table with forced RLS sees every row only
    if its owner is not held back by RLS.** The tests and Compose migrate as a
    superuser; the migration adds policies for the owner but that is not exercised.
  - A new-style Supabase secret key (`sb_secret_…`) goes in the `apikey` header alone; a
    legacy JWT key in both headers. A 404 from the admin API is "already deleted" only if
    the body says `user_not_found`.
  - `test/integration/fixtures.ts` gives every environment a fake `identityAdmin`
    (`env.identityAdmin.deleted`, `.failNext(n)`).
- **Not verified.** The Supabase admin call ran for real on 2026-12-04 (see "Next step", item 2);
  the user is gone from the Supabase list. Not seen: the 404 body for an already-deleted user.
  The migration
  as a non-superuser (check `rolsuper`/`rolbypassrls` of the Cloud SQL `migrator`). The
  account pages and the download in a browser under the production policy. The cost of
  the per-person lock. `AUTH_ADMIN_KEY` is not in the Terraform.
- **Known limit.** A half-finished erasure whose person never finishes it leaves their
  Supabase login alive; nothing deletes it for them.
- **After a rebuild**, the simulator forgets its sessions (see "Phase 5b"): rebuilding
  the stack to see this change loses "Order 2002" too.

## Phase 5d as built: the threat model's fixes and the proof-of-work login (ADR 0018-0021)

- **F3 and F14.** `shared/log-error.ts` (`describeError`) is the only way an error reaches the
  log: name, code, constraint and table, and for a database error no message or stack except
  our own trigger exceptions (`P0001`). `test/log-error.test.ts` fails if any file in `src` logs
  under the `err` key. `resolveUserLimit` counts `HEAD` as the `GET` it mirrors.
- **F13 (ADR 0018).** `worker/inbox.ts` asks the provider before it books a capture, closes a
  payment as expired, books or closes a refund, or attaches a provider refund to ours, and the
  provider's refund must carry our refund's id (`ourRefundId`). `processInbox` takes the provider.
  Tests that post a hand-made `paid` event must first make the provider agree:
  `payAtProvider` in `test/integration/flows.ts` uses the simulator's new `dropped` delivery
  mode. `test/integration/forged-events.test.ts` inserts rows as `acme_webhook`.
- **F5 (ADR 0019).** `requireActive` sends an account without a confirmed authenticator app to
  `/set-up-authenticator` (`lib/second-factor.ts`). `/account` and `/step-up` stay outside it.
- **F6 (ADR 0020).** `scripts/audit-gate.mjs` (tests: `npm run test:scripts`), exceptions in
  `audit-exceptions.json` with a scope, a reason and an end date at most 90 days away,
  `pip-audit` pinned, Dependabot with a 14-day cooldown, `npm ci --ignore-scripts` in CI and in
  both Dockerfiles.
- **Proof of work (ADR 0021).** `lib/altcha.ts` (issues and checks, signed with
  `ALTCHA_HMAC_SECRET`), `app/altcha/challenge/route.ts`, `app/(auth)/login/proof-of-work.tsx`
  (the widget, mounted again under a new key after every attempt) and `pbkdf2-worker.ts` (bundled
  by Next, served from this origin; the CSP gained `worker-src 'self'`). Measured on the build
  machine: median 3.1 s a challenge (8 runs, 2.2 to 3.4), after a first setting at 5.5 to 7.3 s.
  The built image was opened in the desktop app's browser: verified, no console or policy errors.
- **Gotchas found the hard way.**
  - A review found two attacks the first F13 build allowed (a forged `refund.failed`, and a forged
    refund event borrowing a real refund of someone else's by metadata). Both are tests now.
    The lookup prefers a row that already holds the provider's id, so a test for the second has
    to use a provider refund that has no row of ours.
  - In altcha-lib's deterministic mode the proof is the pre-signed derived key, so changing a
    solution's `counter` proves nothing; a forged solution has to change `derivedKey`.
  - The widget's default bundle makes its worker from a `blob:` address, which the strict CSP
    refuses; use `altcha/external` and bundle the worker (the web image copies no `public/`).
  - `node --test` takes a glob (`scripts/*.test.mjs`), not a folder, and has no `test.for`.
  - **Biome cannot run here** (Windows App Control blocks `biome.exe`; so do the `pip-audit` and
    other `.exe` shims in a venv: run `python -m pip_audit`). Format by hand to 100 columns with
    sorted imports and read the reviews' Biome points; CI is the first real run.
  - Backticks in a bash heredoc break the Bash tool here (see Phase 3); write the script with the
    Write tool and run it.
- **Not verified.** The proof of work's console, cookie flags and time in DevTools (a real
  sign-in did work); Biome; the worst-case time of an inbox run against a provider that
  does not answer (bounded, not measured); the proof of work on a slow phone.

## Phase 6 as built: the cloud wiring (ADR 0022)

- **`RUNTIME`** (`local` default, `cloud` from the Terraform, and forced to `cloud` wherever
  Cloud Run sets `K_SERVICE`; `RUNTIME=local` there is refused). In the cloud every service
  refuses plain `redis://`, an http keys address, a shared task token, the emulator, a
  `STRIPE_API_BASE_URL` (Stripe only) and, in the dashboard, the public local ALTCHA secret
  or one under 48 characters. Not `NODE_ENV`: Compose runs production builds.
- **Worker tasks** are authorised by `worker/task-auth.ts`: the shared token locally, or the
  scheduler's Google identity token (RS256, Google's issuer, the worker's address as
  audience, the scheduler's account, verified e-mail) in the cloud. The config takes exactly
  one. Tests: `test/cloud-worker.test.ts`.
- **Pub/Sub in the cloud** with a metadata-server token (`worker/metadata-token.ts`); the
  topic is never created by the worker there.
- **Inbox**: `async_payment_failed` is now confirmed with the provider too. **Reconcile**:
  every check takes merchants in turns (`inTurns`, F16), and payments that failed in the
  last week are compared with the provider; one the provider says was paid is logged with
  `ALERT_MESSAGES.failedButPaid` and not reopened (ADR 0018 addendum).
- **Alert messages** live in `shared/alert-messages.ts`; the monitoring module matches them
  word for word and `test/alert-messages.test.ts` reads the Terraform to check.
- **Migration 0007**: the erased-account marker is kept eight days by its date (F18).
- **Dashboard**: spent proof-of-work challenges in Redis (`lib/spent-store.ts`, `SET NX PX`,
  fails closed); Compose gives the web service the local Redis.
- **Terraform**: one database secret per role and a precondition that fails the plan on a
  shared one (F1); a migration Cloud Run job; the migrator created by hand (F7); four Cloud
  Scheduler jobs with OIDC, the worker's invoker is the scheduler alone; the CI identity
  trusts the repository id and `refs/heads/main` only, acts as the runtime accounts one by
  one (F2); five log alerts that close themselves (F8). Plans with placeholders: 103
  resources. Never applied. `.github/workflows/deploy.yml` runs by hand only.
- **Images** pinned by digest; CI keeps a CycloneDX bill of materials per image (F10).
- **Load tests (6b)** in `load-tests/`: their own Compose project (`acme-pay-load`, own
  database), a local token issuer the API trusts for the run (`setup.mjs keys`, then `seed`
  writes 1,000 synthetic users), k6 pinned by digest. Measured: one API instance saturates at
  about 470 to 500 reads a second, limited by its one Node process (110% CPU; a pool of 20 did
  not help). With 200 users the per-user budget, not capacity, made the 429s: seed enough
  users. In Git Bash set `MSYS_NO_PATHCONV=1` or `/scenarios/...` becomes a Windows path.
- **Gotchas.** The service accounts are keyed by a static list (`local.service_names`): keyed
  by the services map, which names the scheduler and the topic, they make a cycle. A
  `for_each` over values known only after apply fails the plan; key by a fixed string. Cloud
  Run's address is deterministic (`https://<service>-<project number>.<region>.run.app`),
  which is how services name each other in one apply.
- **Biome runs in Docker** (it cannot run on Windows here): `sh scripts/biome-docker.sh check
  --write <files>` before pushing, `sh scripts/biome-docker.sh check .` for what CI sees. It
  formats Markdown too (tables are realigned).

## Phase 7 as built: the warehouse (ADR 0023)

- **F11 first (migration 0008).** The outbox triggers are `SECURITY DEFINER` (owner) and check
  `app_current_merchant_id()`; no service role may insert into `outbox_events`. Tests that write
  refunds or payment events through the superuser connection must use `adminInMerchant`
  (`test/integration/flows.ts`), or the trigger refuses them. Proof:
  `integration/outbox-forgery.test.ts`.
- **`services/warehouse`** (Python 3.12, dbt-core 1.12.7, dbt-duckdb 1.11.1, duckdb 2.0.0):
  `raw.py` (the raw table, same columns as a BigQuery subscription writes), `load.py` (emulator
  → DuckDB, ack after commit), `synthetic.py` (events that follow the state machines, with their
  own totals), `report.py` (one HTML page). `dbt/`: staging de-duplicates by the event id,
  `fct_payments`, `fct_refunds`, `merchant_daily`; `json_text` is the one dialect macro.
- **Tests** (`pytest`, also in CI's "Warehouse" job): the loader against a fake emulator, and the
  whole `dbt build` on synthetic events compared with the generator's truth. Mutation: removing
  the de-duplication fails `test_duplicate_deliveries_are_counted_once`.
- **Run it**: `docker compose --profile warehouse run --rm warehouse` (run once before making
  payments: a subscription sees only what is published after it exists). Verified end to end on
  the stack: payment events written in a merchant's transaction were published by the worker,
  pulled, and built into `fct_payments`.
- **Cloud**: a BigQuery subscription writes the raw table (no code of ours), the `acme-pay-dbt`
  job builds the marts nightly (03:30 UTC) as its own account, started by the scheduler through
  Cloud Run's API. Plans with placeholders: 116 resources. Never run in BigQuery.
- **Gotchas.** Python's tools run in Docker here (`acme-pay/warehouse-dev`: python:3.12-slim
  plus `requirements-dev.txt`), as Windows App Control blocks the `.exe` shims. DuckDB allows
  one database per file and process: after dbt runs in-process, open it without `read_only`. A
  bind-mounted `out/` must not hold a file written by root in another container. On a Linux host the
  `app` user may not be able to write the bind-mounted `out/` at all: make it writable first.
- **Reviewed** (security + code): the security review found that a `paid` could still be
  written to `payment_events` for an open payment and be published; the trigger now requires
  a real change (current status, previous event, allowed step). The code review found the
  ordering tests could not fail (the generator now delivers some events late; a mutation to
  arrival order fails `dbt build`), a source test that would stop the nightly build on a
  BigQuery duplicate (now a warning), and a subscription created before its grants.

## Phase 8 as built: the support agent (ADR 0024)

- **`services/agents`** (FastAPI, httpx, psycopg): `model.py` (the interface), `vertex.py`
  (Gemini `generateContent` with tools, metadata token, temperature 0), `scripted.py` (tests
  only), `payments_data.py` (reads through the API with the asker's token; `FixturePayments`
  for tests), `support.py` (the loop: read-only tools plus `hand_off`, six steps at most),
  `main.py` (`POST /support/answer`; uvicorn runs `agents.main:build --factory`).
- **Evals**: `agents/evals/support_cases.py` (20 cases, six categories, mechanical checks) and
  `run.py` (scores by category; stores with `EVALS_DATABASE_URL`). `test_evals.py` proves the
  harness: a scripted perfect assistant passes every case, a careless one fails the right ones.
- **Backend**: `api/agents-client.ts` (shared token locally, Google identity in the cloud),
  `api/routes/support.ts` (`POST /v1/support/questions`, 10 a minute; `GET /v1/agents/evals`),
  migration 0009 (`agent_eval_runs`, role `acme_evals` insert-only, `scripted` refused).
  `EVALS_DATABASE_PASSWORD` in the migrate job; `evalsDatabaseUrl` in the integration setup.
- **Compose**: the agents service has no model locally, so the API answers
  `support_unavailable`. Verified on the stack: 503 without a model, 401 with a wrong token.
- **Terraform**: only the API may invoke the agents service; it and the evals job may call
  Vertex AI; `vertex_model` is a variable (check Vertex AI's model list); the evals job is run
  by hand. Plans with placeholders: 129 resources.
- **Reviewed.** Security (no critical/high): one question in progress per person, a 25 s
  deadline, the asker's token checked before any model call, the database itself refusing a
  scripted run however spelt and numbers that do not add up, the screen ordered by
  `recorded_at`; the agent holding the full token and data going to Vertex are accepted (G6,
  G7). Code: several tool calls' responses go back to Vertex as one content (it rejects
  otherwise), a run that could not reach the model is never stored, a search says how many
  payments it looked through (`searched_newest`), stricter checks (test set `.2`).
- **Gotchas.** The Python tools run in `acme-pay/agents-dev` (Docker). Never write regexes into
  a Python file through a bash heredoc: `\b` came out as a backspace; use a script file. A JWT minted twice in a
  test differs (its `iat`): compare a forwarded token by its `sub`.

## Phase 9 as built: Text2SQL (ADR 0025)

- **Agents**: `agents/text2sql.py` (`propose`: `run_query` or `cannot_answer`, once; no data,
  no token of the asker), `POST /text2sql/propose`. Evals: `evals/text2sql_cases.py` (17
  cases, fixed rows, reference queries run on DuckDB; `duckdb` is an agents dependency for
  that), `run.py` runs both agents and stores both runs (`agent = 'text2sql'`).
- **API**: `src/reports/sql-guard.ts` (libpg-query 18.2.4, the Postgres parser in WASM, no
  install script; allow-lists of node types, views or CTEs, functions, types, operators),
  `src/reports/run-query.ts` (read-only, 2 s, `SET LOCAL ROLE acme_reports`, `search_path
  reports`, 200 rows plus a flag), `routes/reports.ts` (`POST /v1/reports/questions`, 10 a
  minute; a refused query is 422 and the `generated query refused` alert).
- **Migration 0010**: schema `reports`, three `security_barrier` views filtered by
  `app_current_merchant_id()`, role `acme_reports` (granted to `acme_app`), an owner policy
  to read refunds.
- **The one honest gap**: a query that called `set_config` could change the merchant the
  views filter by; only the function allow-list stops it (mutation: five guard tests fail).
- **Reviewed.** Security (no critical/high; ~45 hostile queries tried): recursion refused (a
  doubling CTE overran the timeout to 3.7 s), operators checked in `ANY (subquery)` and
  `ORDER BY USING` too, only time keywords of `SQLValueFunction`, at most four tables. Code:
  `BETWEEN` allowed, the decline reason returned, UTC days, a 42501/42P01/42883 after the guard
  logged as `generated query refused`, both eval runs stored in one transaction, and the evals'
  DuckDB score stated as "before the guard".
- **Gotchas.** In libpg-query's tree some nodes are plain fields, not wrapped: a cast's type is
  in `typeName`, a WITH is in `withClause`. Check the field names too. A cast's type sits in a `typeName` field, not a wrapped
  `TypeName` node: check both. After `RESET ROLE` inside the reports transaction the
  `search_path` is still `reports`, so a bare table name means the view.

## Threat model (docs/threat-model.md, 2026-11-30)

Written from the code and the ADRs, then read against the code by an independent
security review, which found the first draft overstated some controls and missed some
threats (both corrected). Boundaries TB1-TB9, 100 entries (W web, A API, D database, H
webhooks, K tasks, P provider, Q queue, S Supabase, C build and cloud, L lifecycle, N not built, T Text2SQL), each with control, evidence and a status, and findings F1-F19.

- **Keep it true.** A new route, role, table, secret, component or dependency updates
  it in the same PR; a `Mitigated` entry names its evidence and says if the test would
  pass without the control. Where a test cannot fail for the reason cited, say so.
- **What it changed about earlier records.** ADR 0010's "cannot move money" was true of
  the role's direct reach only: a forged inbox row made the worker book a payment as
  paid (H8, F13, closed by ADR 0018), and a taken-over API can append consistent ledger records for any
  merchant it names (D5). ADR 0010 now says so.
- **What to do with it, in order.** F3, F14, F13, F5 (built, waits for the owner's live check of
  Supabase's enrolment rule) and F6 are done (see "Next step" and "Phase 5d as built"). Next:
  F15 (look at the Supabase project's sign-up, rate-limit and MFA settings and record them),
  F12 (the live checks of 5c-2). Phase 6 with the cloud: F1 (one database secret per
  role), F2 (constrain the CI identity to a branch and to the repository id), F4 (the
  Terraform's missing secrets, now including `ALTCHA_HMAC_SECRET`), F7, F8, F9 (and
  `TRUST_PROXY_HOPS`), F16, F17, F10. F11 (outbox forgery) before the warehouse.
- **Not examined.** Supabase and GitHub settings, the cloud as built, any attack.

## Open items (from the plan, updated)

- Product/repo name: "Acme Pay" / `acme-pay` still provisional.
- Stripe: the owner has a sandbox account, the test key and the webhook secret
  in `.env`. Webhook checked against Stripe for real (2026-11-30): `stripe listen
  --events <the seven types in worker/inbox.ts> --forward-to
  http://localhost:8081/webhooks/stripe` (CLI 1.55 requires `--events`) gives the
  `whsec_`; the signature verified. A `stripe trigger` session is in USD, which
  the system refuses (EUR only), so it is stored as `ignored/unreadable_object`.
  `STRIPE_API_BASE_URL` is empty (simulator); set it to `https://api.stripe.com`
  to call Stripe. Nothing has yet created a payment at the real Stripe.
- Supabase admin key for erasure: `AUTH_ADMIN_KEY` in `.env` (Project Settings, API
  Keys, the "secret" key, `sb_secret_…`; it can delete any user, so it is a real secret).
  Empty means erasure answers 503. Not yet set; see "Phase 5c-2 as built".
- Supabase: project is in Central EU (Frankfurt), seen in the dashboard on
  2026-11-30. The DPA (version 1, 1 Aug 2026) binds on accepting the Terms of
  Service (clause 12.2), so there is nothing to sign; subscribing to the
  sub-processor list is optional.
- Legal texts need a lawyer's review; the retention periods are approved but the accounting-record period still needs an accountant or lawyer to confirm it (phase 5).
- Proof-of-work login library: ALTCHA, decided and built (ADR 0021).
- Support hand-off screen: in evals only vs sixth screen (phase 8).
- Vertex AI model choice (phase 8/9).

## Phase 3 review: resolved

Both review subagents (security and code) ran on the phase 3 diff; neither found
a critical or high issue. Every medium finding was fixed with a guarding test,
and two mutation checks confirmed the new tests fail when the fix is reverted
(outbox ordering, refund-window config). What changed from the first draft:

1. Reconcile-refund window derived from the provider timeout
   (`minSafeRefundReconcileSeconds`); the worker refuses a window too short to
   cover the API's worst-case two-call refund, closing the race where
   reconciliation could fail a refund succeeding at Stripe.
2. Inbox runs `SET CONSTRAINTS ALL IMMEDIATE` inside its savepoint, so a
   commit-time ledger violation is one counted attempt, not a whole-run abort.
3. Outbox enforces per-aggregate order (skip while an earlier unpublished event
   for the same aggregate exists), even after a failed publish.
4. The internet-facing receiver now runs as its own minimal role `acme_webhook`
   (inbox insert + duplicate counter only), split out of `acme_system`.
5. `acme_app`'s `webhook_inbox` SELECT excludes `last_error` (raw exception text).
6. `failOrphans` guards each row with try/catch and counts errors; Pub/Sub
   publisher resets its cached topic on a 404; refund key race maps to 422;
   inconsistent async-failure event is rejected before it writes; scheduler
   cancels unused response bodies.

Deliberately deferred (recorded in ADR 0010/0012, gated to phase 7): the outbox
enqueue triggers run as the caller, so a compromised `acme_app` could forge an
event about its own merchant. No consumer trusts the outbox yet; the triggers
move to a definer role before the first one does.
