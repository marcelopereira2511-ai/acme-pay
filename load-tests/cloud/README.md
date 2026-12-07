# Load test in the cloud

**Status: run once, on 2026-12-07, and torn down.** The numbers are in [../README.md](../README.md#results-in-the-cloud-2026-12-07),
the figures behind them in [results-2026-12-07.json](results-2026-12-07.json), and the decision with its limits in
[ADR 0028](../../docs/adr/0028-cloud-load-test-on-a-temporary-copy.md). Nothing temporary is left in the cloud except the secret `redis-url-load` (the URL of the second Redis, which the owner made earlier in the console; it has no access policy), kept until the owner deletes it with that Upstash database.

## What it measures, and what it does not

The local test ([../README.md](../README.md)) found that one API instance serves about 470 to 500
reads a second, limited by its one Node process. The question it could not answer is how that
scales with instances on Cloud Run, against a real Cloud SQL and over a real network. This run
measures **reads** (the `read` scenario: list 20 payments, open the first) with 1, 2 and 4 API instances (the four-instance revision started three).

It does **not** measure:

- **Webhooks.** The receiver limits to 300 a minute per address, and a made-up `X-Forwarded-For`
  does not get around it (measured 2026-12-04), so one test machine would measure the limiter.
- **Creating payments.** In the cloud the API refuses the simulator and would call Stripe's
  sandbox: that measures Stripe's limits, not ours.

## Why it is built the way it is

- **The API only trusts Supabase**, so the test needs its own issuer. A temporary Cloud Run service
  serves one public key, and a temporary copy of the API (same image, same service account, same
  VPC) trusts it. `prepare.mjs` signs the users' tokens for that issuer.
- **The real database is never touched.** The synthetic merchants, users and payments go into a
  temporary database `acme_pay_load` on the same Cloud SQL instance, which is dropped at the end
  (payments are accounting records and the database refuses to delete them, so they must not be
  seeded into the real one).
- **A second Redis.** The API counts requests in Redis, the real receiver depends on the same
  Redis, and Upstash's free tier has a command quota. A test that spends it would make the real
  receiver answer 503. The temporary API gets its own Upstash database.
- **k6 runs in a Cloud Run job in `europe-west4`**, not on a laptop, so the home connection is not
  what is measured.
- **Cloud SQL's tier is raised for the run** (`db-f1-micro` is a shared core and too small) and put
  back after. Changing the tier restarts the instance.

## What was done (2026-12-07, times UTC)

1. `prepare.mjs` made the key, the tokens of 1,000 users (valid four hours) and the seed SQL; the
   three images were built from `load-tests/` and pushed to Artifact Registry (01:36).
2. A temporary service account with no roles, three temporary secrets, and the database
   `acme_pay_load` next to the real one on `acme-pay-pg`.
3. The issuer (public, one key). Then, as the real migrate job's service account and network, a
   job that ran all ten migrations on `acme_pay_load` and a job that ran the seed (`seeded`).
4. The temporary copy of the API with one instance, tried with a synthetic user's token before any
   load: 401 without a token, 200 with 20 payments, 404 for another merchant's id.
5. Cloud SQL raised from `db-f1-micro` to `db-custom-4-15360` (01:43, the operation took 4 min 46 s),
   then the profile, with the instance count set by making the minimum and the maximum equal:
   for 1, 2 and 4 instances a warm-up of 10 s at 20 iterations a second, then steps of 20 s with
   35 s between them (01:49 to 02:06). `RATE` is iterations a second, each is two requests.
6. The API's logs and Cloud Monitoring were read (see the results), then everything was deleted
   and the tier put back (02:20; the operation took 10 minutes).
7. The real stack was read back and is as it was before: the same revisions of the five services,
   the three jobs, 16 secrets with the same access, no extra service account, image or database.

## What differed from the plan

- **A third temporary secret.** The seed runs `psql`, which refuses `sslmode=no-verify` (the mode
  the Node URLs use against Cloud SQL's own certificate) and needs `require`. The three secrets are
  the migrator's URL, the same with `require`, and the app's URL, all on `acme_pay_load`, built in
  memory from the real ones and never printed.
- **The API's service account was given access to `redis-url-load`**, which had no access policy at
  all. The binding was removed at the end and the policy is empty again.
- **The migration job re-set the real roles' passwords.** The roles are instance-wide and the migration runner sets the four service roles' passwords from the secrets the job carries, which were the real ones: the values were the same, so no credential changed.
- **A temporary service account** (`acme-pay-load-tmp`, no roles) for the issuer and the k6 job, so
  that neither runs as the default compute account.
- **The tier was raised after the temporary API had been tried**, not before the seed, to keep the
  large tier's time to about 40 minutes (01:48 to about 02:27).
- **k6 ran with `--no-thresholds`**, so a saturated step ends the job with success and the summary
  is read from its log whatever the result. The job's retries were 0.
- **The Upstash command counter was not read** (its `INFO` reports the connection, not the account).
  The API's log has no Redis store error, which is the check that the quota was not exhausted.
- **Four instances were asked for and three started** (see the results).
- **Side effect on the real stack.** Each tier change restarts the instance. During the second one
  the real worker answered 500 to its outbox and inbox calls from 02:27 to 02:29 and was healthy
  again at 02:30; no failed call was logged during the first.

## Found during the run

- **k6's own requests-per-second hides saturation.** It divides by the whole run, and a saturated
  step runs on while the queue drains (up to ten seconds). The results count the 200 answers
  completed inside the 20 seconds from Cloud Run's request log instead.
- **Every failure was Cloud Run's, not the API's.** The 429 `aborted after waiting too long for an
  available instance` never reaches the container.
- **An instance id is 182 characters and different instances share their first characters.** Cut
  to 8 or 10 characters, three instances counted as one and a wrong "all traffic on one instance"
  nearly went into the results. Count them whole.
- **`docker login` fed from PowerShell's pipe failed** (`unauthorized: authentication failed`)
  with a valid token (`ya29.`, 260 characters); the same token sent on a Python subprocess's
  standard input worked.
- **A revision's `MinInstancesProvisioned` condition is the place to look** when `min-instances`
  is not honoured: it stayed `Unknown` (`MinInstancesWarming`) for the revision that asked for four.

## Gotchas known before the run

- Forced row-level security binds a table's owner, and the migrator is neither a superuser nor
  `BYPASSRLS` (checked 2026-12-04). `seed-run.sh` therefore turns FORCE off for its inserts and on
  again after; the API's role is not the owner, so RLS applies to it either way.
- The seed SQL predates migrations 0008 to 0010 (outbox triggers, the reports views). On 2026-12-06 it was
  run, through `seed-run.sh` as written, against a scratch Postgres migrated through 0010 as an owner that is
  neither a superuser nor `BYPASSRLS` (like the Cloud SQL `migrator`): 20 merchants, 1 000 memberships and
  1 000 payments went in, and the API's role read 50 payments for one merchant and none without one.
  `sh load-tests/cloud/check-seed-local.sh` repeats it (Docker, Node and the `acme-pay/backend:local` image).
  On 2026-12-07 it ran in the cloud as written and worked. The script refuses any database but
  `acme_pay_load`, and forces again only the tables that were forced: one table (`unlinked_proofs`,
  migration 0006) is deliberately not forced, because `SECURITY DEFINER` triggers write to it, and
  forcing it would break the erasure of an account.
- The k6 image had its users' tokens in it, valid four hours and only for the temporary issuer. It was
  deleted with the rest.

## Repeating it

Everything above is scripted by the files in this folder except the `gcloud` calls, which were made
from a small helper that was not kept. To repeat: the steps in "What was done", the tier change last
before the load and first after it, and a check of the real stack at the end. One experiment worth making first, left open: the same single-instance step with `DATABASE_POOL_MAX=20` on the temporary API (it tests one reading; CPU is not ruled out either).
